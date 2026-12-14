import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { handleBotPolicy } from "../../apps/gateway/dist/commands/bot-policy.js";
import { handlePolicy } from "../../apps/gateway/dist/commands/policy.js";

const guild = "9007199254740993", other = "18446744073709551615", owner = "10";
const defaults = (guild_id) => ({
  schema_version: 1, guild_id, policy_revision: 1, raid_mode: "disabled",
  join_threshold: 10, window_seconds: 60,
});
function temp(t) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-policy-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function setup(t) {
  const directory = temp(t);
  const storage = openStorage(directory);
  t.after(() => storage.close());
  storage.registerGuild(guild);
  storage.registerGuild(other);
  return { storage, directory };
}
function v2(directory) {
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  for (const migration of ["001_guilds.sql", "002_guild_exemptions.sql"]) {
    db.exec(readFileSync(new URL("../../database/migrations/" + migration, import.meta.url), "utf8"));
  }
  db.exec("PRAGMA user_version = 2");
  db.prepare("INSERT INTO guilds VALUES (?)").run(guild);
  db.prepare("INSERT INTO guild_exemptions VALUES (?, ?, ?)").run(guild, "member", "42");
  return db;
}

test("v2 migration backfills disabled defaults and preserves existing exemptions", (t) => {
  const directory = temp(t);
  v2(directory).close();
  let storage = openStorage(directory);
  try {
    assert.deepEqual(storage.getMemberPolicy(guild), defaults(guild));
    assert.equal(storage.hasExemption(guild, "member", "42"), true);
    storage.registerGuild(other);
    assert.deepEqual(storage.getMemberPolicy(other), defaults(other));
    storage.setMemberPolicy(guild, 1, "observe", 2, 3600);
    storage.registerGuild(guild);
    assert.equal(storage.getMemberPolicy(guild).policy_revision, 2);
  } finally { storage.close(); }
  storage = openStorage(directory);
  try {
    assert.deepEqual(storage.getMemberPolicy(guild), { ...defaults(guild), policy_revision: 2,
      raid_mode: "observe", join_threshold: 2, window_seconds: 3600 });
    assert.deepEqual(storage.getMemberPolicy(other), defaults(other));
  } finally { storage.close(); }
});

test("v3 migration rolls back completely when the trigger cannot be created", (t) => {
  const directory = temp(t);
  const db = v2(directory);
  try {
    db.exec("CREATE TRIGGER guild_member_policy_default AFTER INSERT ON guilds BEGIN SELECT 1; END");
    assert.throws(() => openStorage(directory));
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 2);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'member_policies'").get(), undefined);
    assert.equal(db.prepare("SELECT subject_id FROM guild_exemptions").get().subject_id, "42");
    db.exec("DROP TRIGGER guild_member_policy_default");
  } finally { db.close(); }
  openStorage(directory).close();
});

test("compare-and-swap prevents stale writes and isolates guild revisions", (t) => {
  const { storage } = setup(t);
  const a = storage.getMemberPolicy(guild);
  const b = storage.getMemberPolicy(guild);
  const saved = storage.setMemberPolicy(guild, a.policy_revision, "observe", 10000, 1);
  assert.equal(saved.policy_revision, 2);
  assert.throws(() => storage.setMemberPolicy(guild, b.policy_revision, "disabled", 2, 60),
    { message: "POLICY_REVISION_CONFLICT" });
  assert.deepEqual(storage.getMemberPolicy(guild), saved);
  assert.deepEqual(storage.getMemberPolicy(other), defaults(other));
  assert.equal(storage.setMemberPolicy(other, 1, "disabled", 2, 1).policy_revision, 2);
});

test("invalid inputs, unavailable guild and exhausted revision fail closed", (t) => {
  const { storage, directory } = setup(t);
  for (const [revision, mode, threshold, window] of [
    [0, "observe", 2, 1], [1.5, "observe", 2, 1], ["1", "observe", 2, 1],
    [1, "quarantine", 2, 1], [1, "observe", 1, 1], [1, "observe", 10001, 1],
    [1, "observe", 2.5, 1], [1, "observe", 2, 0], [1, "observe", 2, 3601],
  ]) assert.throws(() => storage.setMemberPolicy(guild, revision, mode, threshold, window),
    { message: "INVALID_MEMBER_POLICY" });
  assert.throws(() => storage.setMemberPolicy("42", 1, "observe", 2, 1), { message: "INVALID_GUILD_ID" });
  assert.deepEqual(storage.getMemberPolicy(guild), defaults(guild));
  storage.close();
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    assert.throws(() => db.exec("UPDATE member_policies SET raid_mode = 'quarantine'"));
    db.prepare("UPDATE member_policies SET policy_revision = ? WHERE guild_id = ?").run(Number.MAX_SAFE_INTEGER, guild);
  } finally { db.close(); }
  const reopened = openStorage(directory);
  try {
    assert.throws(() => reopened.setMemberPolicy(guild, Number.MAX_SAFE_INTEGER, "observe", 2, 1),
      { message: "POLICY_REVISION_EXHAUSTED" });
    assert.equal(reopened.getMemberPolicy(guild).policy_revision, Number.MAX_SAFE_INTEGER);
  } finally { reopened.close(); }
});

function command(storage, { actor = owner, operation = "set", revision = 1, mode = "observe",
  threshold = 5, window = 30, responseGuild = guild, cancel = false, fail = false } = {}) {
  const controller = new AbortController();
  const replies = [], calls = [];
  const interaction = {
    inGuild: () => true, guildId: guild, user: { id: actor }, locale: "fr",
    client: { rest: { async get(path, { signal }) {
      calls.push(path);
      signal.throwIfAborted();
      if (cancel) controller.abort();
      if (fail) throw new Error("synthetic API failure");
      return { id: responseGuild, owner_id: owner };
    } } },
    options: {
      getString: (name) => ({ operation, mode })[name],
      getInteger: (name) => ({ revision, threshold, window })[name],
    },
    deferReply: async (value) => replies.push(value),
    editReply: async (value) => replies.push(value),
  };
  return { replies, calls, run: () => handlePolicy(interaction, storage, controller.signal, () => true) };
}

test("owner may read and update, stale command receives conflict without mutation", async (t) => {
  const { storage } = setup(t);
  const status = command(storage, { operation: "status", revision: null, mode: null, threshold: null, window: null });
  await status.run();
  assert.match(status.replies[1].content, /Révision: 1/);
  assert.match(status.replies[1].content, /Désactivé/);
  const update = command(storage);
  await update.run();
  assert.equal(update.replies[0].flags, 64);
  assert.match(update.replies[1].content, /Révision: 2/);
  assert.deepEqual(update.replies[1].allowedMentions, { parse: [] });
  assert.deepEqual(update.calls, ["/guilds/" + guild]);
  const stale = command(storage);
  await stale.run();
  assert.match(stale.replies[1].content, /La politique a changé/);
  assert.equal(storage.getMemberPolicy(guild).policy_revision, 2);
});

test("non-owner, cross-guild response, invalid settings and cancellation cannot write", async (t) => {
  const { storage } = setup(t);
  for (const options of [{ actor: "11" }, { responseGuild: other }, { cancel: true },
    { fail: true }, { mode: "quarantine" }, { threshold: null }, { operation: "status" }]) {
    const c = command(storage, options);
    await c.run();
    assert.deepEqual(storage.getMemberPolicy(guild), defaults(guild));
    assert.deepEqual(storage.getMemberPolicy(other), defaults(other));
    if (options.actor) assert.match(c.replies[1].content, /Seul le propriétaire/);
    if (options.cancel) assert.equal(c.replies.length, 1);
  }
});

test("bot policy defaults disabled, shares revision and survives restart", t => {
  const { storage, directory } = setup(t);
  assert.deepEqual(storage.getBotPolicy(guild), { revision: 1, enabled: false, ids: [] });
  assert.equal(storage.setBotPolicy(guild, 1, "add", "42").revision, 2);
  assert.throws(() => storage.setMemberPolicy(guild, 1, "observe", 2, 60), { message: "POLICY_REVISION_CONFLICT" });
  assert.deepEqual(storage.setBotPolicy(guild, 2, "enable", null), { revision: 3, enabled: true, ids: ["42"] });
  assert.deepEqual(storage.getBotPolicy(other), { revision: 1, enabled: false, ids: [] });
  storage.close();
  const next = openStorage(directory);
  try {
    assert.deepEqual(next.getBotPolicy(guild), { revision: 3, enabled: true, ids: ["42"] });
    assert.equal(next.setBotPolicy(guild, 3, "disable", null).enabled, false);
    assert.deepEqual(next.setBotPolicy(guild, 4, "remove", "42").ids, []);
  } finally { next.close(); }
});

test("bot allowlist capacity and stale writes fail atomically", t => {
  const { storage } = setup(t);
  for (let i = 1; i <= 32; i++) storage.setBotPolicy(guild, i, "add", String(i));
  assert.throws(() => storage.setBotPolicy(guild, 33, "add", "33"), { message: "BOT_POLICY_LIMIT" });
  assert.throws(() => storage.setBotPolicy(guild, 1, "remove", "1"), { message: "POLICY_REVISION_CONFLICT" });
  for (const id of ["0", "01", "18446744073709551616"]) assert.throws(() => storage.setBotPolicy(guild, 33, "add", id));
  assert.equal(storage.getBotPolicy(guild).revision, 33);
  assert.equal(storage.getBotPolicy(guild).ids.length, 32);
  assert.equal(storage.setBotPolicy(guild, 33, "add", "1").ids.length, 32);
});

test("bot policy command is owner-only, private and checks current revision", async t => {
  const { storage } = setup(t);
  async function run(operation, revision, bot, actor = owner, transfer = false) {
    const replies = [];
    let reads = 0;
    const interaction = { guildId: guild, inGuild: () => true, user: { id: actor }, locale: "fr",
      client: { rest: { async get(path, { signal }) {
        signal.throwIfAborted(); assert.equal(path, "/guilds/" + guild);
        return { id: guild, owner_id: ++reads === 2 && transfer ? "99" : owner };
      } } }, options: { getString: name => ({ operation, bot })[name], getInteger: () => revision },
      deferReply: async value => replies.push(value), editReply: async value => replies.push(value) };
    await handleBotPolicy(interaction, storage, new AbortController().signal, () => true);
    assert.equal(replies[0].flags, 64);
    assert.deepEqual(replies[1].allowedMentions, { parse: [] });
    return replies[1].content;
  }
  assert.match(await run("add", 1, "42", "11"), /refusée/);
  assert.match(await run("add", 1, "42"), /42/);
  assert.match(await run("enable", 1, null), /révision de politique a changé/);
  assert.match(await run("enable", 2, null), /Liste activée/);
  assert.match(await run("status", null, null, owner, true), /refusée/);
  assert.equal(storage.getBotPolicy(guild).revision, 3);
});
