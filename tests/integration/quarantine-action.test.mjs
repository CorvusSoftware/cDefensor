import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { handleQuarantineAction } from "../../apps/gateway/dist/commands/quarantine-action.js";

const guild = "9007199254740993", channel = "9007199254740994", member = "42", owner = "10", bot = "13";
function setup(t, before = null) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-quarantine-action-"));
  let storage = openStorage(directory);
  t.after(() => { storage.close(); rmSync(directory, { recursive: true, force: true }); });
  const joined = new Date(Date.now() - 1000).toISOString();
  storage.registerGuild(guild);
  storage.setMemberPolicy(guild, 1, "observe", 2, 60);
  const plan = storage.saveQuarantinePlan(guild, channel, member, owner, before, Date.now(),
    { joined_at: joined, policy_revision: 2 });
  const raw = { id: channel, guild_id: guild, type: 0, parent_id: null,
    permission_overwrites: before === null ? [] : [{ id: member, type: 1, ...before }] };
  const target = { user: { id: member }, roles: [], joined_at: joined };
  const writes = [];
  let loss = false;
  const rest = {
    async get(path, { signal }) {
      signal.throwIfAborted();
      if (path === "/guilds/" + guild) return { id: guild, owner_id: owner };
      if (path.endsWith("/roles")) return [{ id: guild, position: 0, permissions: "3072" }, { id: "100", position: 3, permissions: "268435456" }];
      if (path.endsWith("/" + owner)) return { user: { id: owner }, roles: [] };
      if (path.endsWith("/" + bot)) return { user: { id: bot }, roles: ["100"] };
      if (path.endsWith("/" + member)) return { ...target };
      if (path === "/channels/" + channel) return structuredClone(raw);
      throw new Error("unexpected route");
    },
    async put(path, { body }) {
      assert.equal(path, "/channels/" + channel + "/permissions/" + member);
      assert.ok(["apply_unknown", "release_unknown"].includes(storage.getQuarantineAction(guild, plan.plan_id).status));
      writes.push(["put", body]);
      raw.permission_overwrites = [{ id: member, ...body }];
      if (loss) throw Error("synthetic transport loss");
    },
    async delete(path) {
      assert.equal(path, "/channels/" + channel + "/permissions/" + member);
      assert.equal(storage.getQuarantineAction(guild, plan.plan_id).status, "release_unknown");
      writes.push(["delete"]);
      raw.permission_overwrites = [];
      if (loss) throw Error("synthetic transport loss");
    },
  };
  async function run(operation, options = {}) {
    const replies = [];
    const interaction = { inGuild: () => true, guildId: guild, user: { id: options.actor ?? owner }, locale: "en",
      client: { user: { id: bot }, rest },
      options: { getString: name => ({ operation, id: operation === "list" ? null : plan.plan_id })[name],
        getBoolean: () => ["apply","release"].includes(operation) ? options.verified ?? true : options.verified ?? null },
      deferReply: async () => {}, editReply: async value => replies.push(value.content) };
    await handleQuarantineAction(interaction, storage, options.disabled ? undefined : guild, new AbortController().signal, () => true);
    return replies[0];
  }
  return { raw, target, writes, plan, run, storage: () => storage,
    action: () => storage.getQuarantineAction(guild, plan.plan_id), lose: () => { loss = true; },
    restart() { storage.close(); storage = openStorage(directory); } };
}

test("explicit apply is disabled by default and rejects non-owner or unverified request", async t => {
  const s = setup(t);
  await s.run("apply", { disabled: true });
  await s.run("apply", { actor: "11" });
  await s.run("apply", { verified: false });
  assert.equal(s.action(), null);
  assert.deepEqual(s.writes, []);
});

for (const before of [null, { allow: "0", deny: "0" }, { allow: "2048", deny: "0" }]) {
  test("confirmed restriction restores exact initial overwrite " + JSON.stringify(before), async t => {
    const s = setup(t, before);
    await s.run("apply");
    assert.equal(s.action().status, "applied");
    assert.throws(() => s.storage().getQuarantinePlan(guild, s.plan.plan_id));
    s.restart();
    await s.run("apply");
    assert.equal(s.writes.length, 1);
    assert.match(await s.run("list", { disabled: true }), new RegExp(s.plan.plan_id));
    await s.run("release", { disabled: true });
    assert.equal(s.action().status, "released");
    assert.deepEqual(s.raw.permission_overwrites, before === null ? [] : [{ id: member, type: 1, ...before }]);
    await s.run("release");
    assert.equal(s.writes.length, 2);
  });
}

test("lost apply response remains unknown; matching state cannot authorize a release", async t => {
  const s = setup(t);
  s.lose();
  await s.run("apply");
  assert.equal(s.action().status, "apply_unknown");
  s.restart();
  await s.run("apply");
  await s.run("release");
  await s.run("reconcile");
  assert.equal(s.action().status, "apply_unknown");
  assert.equal(s.writes.length, 1);
  s.raw.permission_overwrites = [];
  await s.run("reconcile", { verified: true });
  assert.equal(s.action().status, "apply_unknown");
  const settled = s.action().updated_ms + 60001;
  t.mock.method(Date, "now", () => settled);
  await s.run("reconcile");
  assert.equal(s.action().status, "apply_unknown");
  await s.run("reconcile", { verified: true });
  assert.equal(s.action().status, "reconciled");
  assert.equal(s.writes.length, 1);
});

test("lost release response is not replayed; original state closes by read-only reconciliation", async t => {
  const s = setup(t);
  await s.run("apply");
  s.lose();
  await s.run("release");
  assert.equal(s.action().status, "release_unknown");
  s.restart();
  await s.run("release");
  assert.equal(s.writes.length, 2);
  await s.run("reconcile");
  assert.equal(s.action().status, "release_unknown");
  const settled = s.action().updated_ms + 60001;
  t.mock.method(Date, "now", () => settled);
  await s.run("reconcile", { verified: true });
  assert.equal(s.action().status, "reconciled");
  assert.equal(s.writes.length, 2);
});

test("fresh exemption, category, rejoin, policy change and overwrite conflict block apply", async t => {
  const s = setup(t);
  s.storage().setExemption(guild, "member", member, true);
  await s.run("apply");
  s.storage().setExemption(guild, "member", member, false);
  s.raw.parent_id = "99";
  await s.run("apply");
  s.raw.parent_id = null;
  const joined = s.target.joined_at;
  s.target.joined_at = new Date(Date.parse(joined) + 1).toISOString();
  await s.run("apply");
  s.target.joined_at = joined;
  s.raw.permission_overwrites = [{ id: member, type: 1, allow: "2048", deny: "0" }];
  await s.run("apply");
  s.raw.permission_overwrites = [];
  s.storage().setMemberPolicy(guild, 2, "disabled", 2, 60);
  await s.run("apply");
  assert.equal(s.action(), null);
  assert.deepEqual(s.writes, []);
});

test("concurrent administrator overwrite is preserved and active action survives expiry", async t => {
  const s = setup(t);
  await s.run("apply");
  const changed = [{ id: member, type: 1, allow: "1024", deny: "2048" }];
  s.raw.permission_overwrites = changed;
  assert.match(await s.run("release"), /Conflict/);
  assert.deepEqual(s.raw.permission_overwrites, changed);
  s.storage().purgeQuarantinePlans(Date.now() + 86400001);
  s.storage().purgeQuarantineActions(Date.now() + 86400001);
  s.restart();
  assert.equal(s.action().status, "applied");
  assert.equal(s.writes.length, 1);
  assert.equal(s.storage().getQuarantineAction("99", s.plan.plan_id), null);
});

test("v8 migration keeps existing plans non-executable and preserves policy", t => {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-quarantine-migration-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  const id = "00000000-0000-4000-8000-000000000001";
  try {
    for (const name of ["001_guilds.sql", "002_guild_exemptions.sql", "003_member_policies.sql",
      "004_member_events.sql", "005_member_observations.sql", "006_incident_reviews.sql", "007_manual_timeouts.sql", "008_quarantine_plans.sql"]) {
      db.exec(readFileSync(new URL("../../database/migrations/" + name, import.meta.url), "utf8"));
    }
    db.prepare("INSERT INTO guilds VALUES (?)").run(guild);
    db.exec("UPDATE member_policies SET raid_mode = 'observe'; PRAGMA user_version = 8");
    db.prepare("INSERT INTO quarantine_plans VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, '0', '2048')").run(id, guild, channel, member, owner, Date.now());
  } finally { db.close(); }
  const storage = openStorage(directory);
  try {
    assert.equal(storage.getQuarantinePlan(guild, id).joined_at, null);
    assert.equal(storage.getMemberPolicy(guild).raid_mode, "observe");
    assert.throws(() => storage.claimQuarantineAction(guild, id, owner));
    assert.deepEqual(storage.listQuarantineActions(guild), []);
  } finally { storage.close(); }
});
