import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { handleExemptions } from "../../apps/gateway/dist/commands/exemptions.js";

const guild = "9007199254740993", other = "9007199254740994", id = "18446744073709551615", owner = "10";
const migration = readFileSync(new URL("../../database/migrations/001_guilds.sql", import.meta.url), "utf8");
function temp(t) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-exemptions-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function setup(t) {
  const storage = openStorage(temp(t));
  t.after(() => storage.close());
  storage.registerGuild(guild);
  storage.registerGuild(other);
  return storage;
}

test("migrates existing v1 database and preserves exemptions across restart", (t) => {
  const directory = temp(t);
  const old = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  old.exec(migration + "PRAGMA user_version = 1");
  old.prepare("INSERT INTO guilds VALUES (?)").run(guild);
  old.close();
  let storage = openStorage(directory);
  try {
    assert.equal(storage.hasGuild(guild), true);
    storage.setExemption(guild, "member", id, true);
    storage.setExemption(guild, "member", id, true);
  } finally { storage.close(); }
  storage = openStorage(directory);
  try {
    assert.equal(storage.hasExemption(guild, "member", id), true);
    storage.setExemption(guild, "member", id, false);
    storage.setExemption(guild, "member", id, false);
    assert.equal(storage.hasExemption(guild, "member", id), false);
  } finally { storage.close(); }
});

test("migration failure preserves original schema version and guild data", (t) => {
  const directory = temp(t);
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    db.exec(migration + "PRAGMA user_version = 1; CREATE TABLE guild_exemptions (conflict TEXT)");
    db.prepare("INSERT INTO guilds VALUES (?)").run(guild);
    assert.throws(() => openStorage(directory));
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 1);
    assert.equal(db.prepare("SELECT guild_id FROM guilds").get().guild_id, guild);
    db.exec("DROP TABLE guild_exemptions");
  } finally { db.close(); }
  openStorage(directory).close();
});

test("exemptions are scoped by guild and kind, with canonical IDs", (t) => {
  const storage = setup(t);
  storage.setExemption(guild, "role", id, true);
  assert.equal(storage.hasExemption(guild, "role", id), true);
  assert.equal(storage.hasExemption(other, "role", id), false);
  assert.equal(storage.hasExemption(guild, "member", id), false);
  assert.throws(() => storage.setExemption("42", "role", id, true), { message: "INVALID_EXEMPTION_KEY" });
  assert.throws(() => storage.setExemption(guild, "role", guild, true));
  for (const bad of [42, "", "0", "01", "18446744073709551616", "1\n", "1\0"]) {
    assert.throws(() => storage.setExemption(guild, "member", bad, true));
  }
  assert.throws(() => storage.setExemption(guild, "global", id, true));
});

test("per-guild limit is bounded, duplicate additions remain idempotent", (t) => {
  const storage = setup(t);
  for (let i = 1; i <= 256; i++) storage.setExemption(guild, "member", String(i), true);
  storage.setExemption(guild, "member", "1", true);
  assert.throws(() => storage.setExemption(guild, "member", "257", true), { message: "EXEMPTION_LIMIT" });
  storage.setExemption(other, "member", "257", true);
  storage.setExemption(guild, "member", "1", false);
  storage.setExemption(guild, "member", "257", true);
  assert.equal(storage.hasExemption(guild, "member", "257"), true);
});

function command(storage, { actor = owner, operation = "add", kind = "member", target = id,
  owners = [owner, owner], channelGuild = guild, fail = false, cancel = false } = {}) {
  const replies = [], calls = [];
  let ownerReads = 0;
  const controller = new AbortController();
  const rest = { async get(path, { signal }) {
    calls.push(path);
    signal.throwIfAborted();
    if (path === "/guilds/" + guild) return { id: guild, owner_id: owners[Math.min(ownerReads++, owners.length - 1)] };
    if (fail) throw new Error("synthetic API failure");
    if (cancel) controller.abort();
    if (path === "/guilds/" + guild + "/members/" + target) return { user: { id: target } };
    if (path === "/guilds/" + guild + "/roles/" + target) return { id: target };
    if (path === "/channels/" + target) return { id: target, guild_id: channelGuild, type: 0 };
    throw new Error("unexpected route");
  } };
  const interaction = {
    inGuild: () => true, guildId: guild, user: { id: actor }, locale: "fr",
    client: { rest },
    options: { getString: (name) => ({ operation, kind, id: target })[name] },
    deferReply: async (value) => replies.push(value),
    editReply: async (value) => replies.push(value),
  };
  return { calls, replies, run: () => handleExemptions(interaction, storage, controller.signal, () => true) };
}

test("owner may add member, role or channel and remove a stale subject without REST lookup", async (t) => {
  const storage = setup(t);
  for (const kind of ["member", "role", "channel"]) {
    const c = command(storage, { kind });
    await c.run();
    assert.equal(storage.hasExemption(guild, kind, id), true);
    assert.equal(c.replies[0].flags, 64);
    assert.match(c.replies[1].content, /Exemption enregistrée/);
    assert.deepEqual(c.replies[1].allowedMentions, { parse: [] });
    assert.equal(c.calls.filter((x) => x === "/guilds/" + guild).length, 2);
    const status = command(storage, { kind, operation: "status", fail: true });
    await status.run();
    assert.match(status.replies[1].content, /Exemption enregistrée/);
    const remove = command(storage, { kind, operation: "remove", fail: true });
    await remove.run();
    assert.equal(storage.hasExemption(guild, kind, id), false);
    assert.deepEqual(remove.calls, ["/guilds/" + guild]);
  }
});

test("non-owner, ownership transfer, wrong guild, invalid input and cancellation cannot write", async (t) => {
  const storage = setup(t);
  for (const options of [
    { actor: "11" }, { owners: [owner, "11"] },
    { kind: "channel", channelGuild: other },
    { kind: "role", target: guild }, { target: "0" },
    { fail: true }, { cancel: true },
  ]) {
    const c = command(storage, options);
    await c.run();
    for (const kind of ["member", "role", "channel"]) assert.equal(storage.hasExemption(guild, kind, id), false);
    if (options.actor) {
      assert.deepEqual(c.calls, ["/guilds/" + guild]);
      assert.match(c.replies[1].content, /Seul le propriétaire/);
    }
    if (options.cancel) assert.equal(c.replies.length, 1);
  }
  const add = command(storage);
  await add.run();
  await command(storage, { actor: "11", operation: "remove" }).run();
  assert.equal(storage.hasExemption(guild, "member", id), true);
});
