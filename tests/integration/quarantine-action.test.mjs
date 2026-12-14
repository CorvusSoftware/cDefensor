import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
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
  let loss = false, channelHook, currentOwner = owner;
  let roles = [{ id: guild, position: 0, permissions: "3072" }, { id: "100", position: 3, permissions: "268435456" }];
  const rest = {
    async get(path, { signal }) {
      signal.throwIfAborted();
      if (path === "/guilds/" + guild) return { id: guild, owner_id: currentOwner };
      if (path.endsWith("/roles")) return structuredClone(roles);
      if (path.endsWith("/" + owner)) return { user: { id: owner }, roles: [] };
      if (path.endsWith("/" + bot)) return { user: { id: bot }, roles: ["100"] };
      if (path.endsWith("/" + member)) return { ...target };
      if (path === "/channels/" + channel) {
        const result = structuredClone(raw);
        channelHook?.();
        return result;
      }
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
      deferReply: async value => { assert.equal(value.flags, 64); },
      editReply: async value => {
        assert.deepEqual(value.allowedMentions, { parse: [] });
        replies.push(value.content);
      } };
    await handleQuarantineAction(interaction, storage, options.disabled ? undefined : guild, new AbortController().signal, () => true);
    return replies[0];
  }
  return { directory, raw, target, writes, plan, run, storage: () => storage,
    transfer: () => { currentOwner = "11"; },
    close: () => storage.close(), onChannel: (hook) => { channelHook = hook; },
    setRoles: (value) => { roles = value; },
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

test("rechecks membership and role changes between channel reads before mutation", async t => {
  const s = setup(t);
  const joined = s.target.joined_at;
  s.onChannel(() => { s.target.joined_at = new Date(Date.parse(joined) + 1).toISOString(); });
  await s.run("apply");
  assert.equal(s.action(), null);
  s.target.joined_at = joined;
  s.onChannel(() => s.setRoles([{ id: guild, position: 0, permissions: "3072" }, { id: "100", position: 3, permissions: "0" }]));
  await s.run("apply");
  assert.equal(s.action(), null);
  assert.deepEqual(s.writes, []);
});

test("channel exemption blocks sanction but never blocks a confirmed corrective release", async t => {
  const s = setup(t);
  s.storage().setExemption(guild, "channel", channel, true);
  await s.run("apply");
  assert.equal(s.action(), null);
  s.storage().setExemption(guild, "channel", channel, false);
  await s.run("apply");
  assert.equal(s.action().status, "applied");
  s.storage().setExemption(guild, "channel", channel, true);
  s.storage().setExemption(guild, "member", member, true);
  await s.run("release");
  assert.equal(s.action().status, "released");
  assert.equal(s.writes.length, 2);
});

test("owner status exposes persisted actors and transition dates without raw API data", async t => {
  const s = setup(t);
  await s.run("apply");
  await s.run("release");
  const row = s.action();
  s.restart();
  assert.equal(row.applied_by, owner);
  assert.equal(row.release_by, owner);
  assert.equal(row.updated_by, owner);
  assert.ok(row.created_ms <= row.release_ms && row.release_ms <= row.updated_ms);
  const status = await s.run("status", { disabled: true });
  assert.match(status, /Apply intent: 10/);
  assert.match(status, /Release intent: 10/);
  assert.match(status, /Last recorded transition: 10/);
  assert.ok(status.includes(new Date(row.updated_ms).toISOString()));
  assert.doesNotMatch(await s.run("status", { actor: "11" }), /Apply intent/);
});

const childSource = `
  import assert from "node:assert/strict";
  import { readFileSync, writeFileSync } from "node:fs";
  const [storageUrl, executorUrl, directory, id, operation, moment, marker] = process.argv.slice(1);
  const { openStorage } = await import(storageUrl);
  const { applyQuarantine, reviewQuarantine } = await import(executorUrl);
  const storage = openStorage(directory);
  const guild = "9007199254740993", channel = "9007199254740994", member = "42", owner = "10", bot = "13";
  const row = operation === "apply" ? storage.getQuarantinePlan(guild, id) : storage.getQuarantineAction(guild, id);
  const raw = JSON.parse(readFileSync(marker, "utf8"));
  const signal = new AbortController().signal;
  function crash(path, desired) {
    assert.equal(path, "/channels/" + channel + "/permissions/" + member);
    assert.equal(storage.getQuarantineAction(guild, id).status, operation === "apply" ? "apply_unknown" : "release_unknown");
    if (moment === "after") {
      raw.permission_overwrites = desired === null ? [] : [{ id: member, ...desired }];
      writeFileSync(marker, JSON.stringify(raw));
    }
    process.kill(process.pid, "SIGKILL");
  }
  const rest = {
    async get(path, { signal }) {
      signal.throwIfAborted();
      if (path === "/guilds/" + guild) return { id: guild, owner_id: owner };
      if (path.endsWith("/roles")) return [{ id: guild, position: 0, permissions: "3072" }, { id: "100", position: 3, permissions: "268435456" }];
      if (path.endsWith("/" + owner)) return { user: { id: owner }, roles: [] };
      if (path.endsWith("/" + bot)) return { user: { id: bot }, roles: ["100"] };
      if (path.endsWith("/" + member)) return { user: { id: member }, roles: [], joined_at: row.joined_at };
      if (path === "/channels/" + channel) return structuredClone(raw);
      throw Error("unexpected route");
    },
    async put(path, { body }) { crash(path, body); },
    async delete(path) { crash(path, null); },
  };
  if (operation === "apply") await applyQuarantine(rest, storage, guild, id, owner, bot, signal, () => true);
  else await reviewQuarantine(rest, storage, row, owner, bot, true, true, signal, () => true);
  throw Error("expected SIGKILL");
`;

for (const operation of ["apply", "release"]) {
  for (const moment of ["before", "after"]) {
    test("SIGKILL " + moment + " simulated " + operation + " leaves durable unknown and no replay", async t => {
      const s = setup(t);
      if (operation === "release") await s.run("apply");
      const marker = join(s.directory, "simulated-channel.json");
      writeFileSync(marker, JSON.stringify(s.raw));
      s.close();
      const child = spawnSync(process.execPath, [...process.execArgv, "--input-type=module", "-e", childSource,
        new URL("../../apps/gateway/dist/persistence/storage.js", import.meta.url).href,
        new URL("../../apps/gateway/dist/enforcement/quarantine-action.js", import.meta.url).href,
        s.directory, s.plan.plan_id, operation, moment, marker], { encoding: "utf8", timeout: 10000 });
      assert.equal(child.signal, "SIGKILL", child.stderr);
      s.restart();
      const unknown = s.action();
      assert.equal(unknown.status, operation === "apply" ? "apply_unknown" : "release_unknown");
      const simulated = JSON.parse(readFileSync(marker, "utf8"));
      const restricted = (operation === "apply" && moment === "after") || (operation === "release" && moment === "before");
      assert.deepEqual(simulated.permission_overwrites, restricted ? [{ id: member, type: 1, allow: "0", deny: "2048" }] : []);
      s.raw.permission_overwrites = simulated.permission_overwrites;
      const writes = s.writes.length;
      await s.run("apply");
      await s.run("release");
      await s.run("reconcile", { verified: true });
      assert.equal(s.action().status, unknown.status);
      const settled = unknown.updated_ms + 60001;
      t.mock.method(Date, "now", () => settled);
      await s.run("reconcile", { verified: true });
      assert.equal(s.action().status, restricted ? unknown.status : "reconciled");
      assert.equal(s.writes.length, writes);
    });
  }
}

test("before purge restriction status hides expired releases and preserves unresolved actions", async t => {
  const s = setup(t), active = setup(t), uncertain = setup(t);
  uncertain.lose();
  for (const item of [s, active, uncertain]) await item.run("apply");
  await s.run("release");
  const { action_id: id, updated_ms } = s.action();
  let time = updated_ms + 86400000 - 1;
  t.mock.method(Date, "now", () => time);
  assert.ok((await s.run("status")).includes(id));
  time++;
  for (const op of ["status", "apply", "release", "reconcile"]) {
    assert.ok(!(await s.run(op)).includes(id));
  }
  assert.equal(s.writes.length, 2);
  assert.equal(active.action().status, "applied");
  assert.equal(uncertain.action().status, "apply_unknown");
});

test("restriction transitions use a single timestamp for persistence and readback", t => {
  const s = setup(t), now = Date.now(), id = s.plan.plan_id;
  const storage = s.storage();
  storage.claimQuarantineAction(guild, id, owner, now);
  t.mock.method(Date, "now", () => now + 86400000);
  assert.equal(storage.finishQuarantineAction(guild, id, owner, "failed", now).status, "failed");
  assert.equal(storage.getQuarantineAction(guild, id), null);
});

test("compare distinguishes planned, conflicting and original rules without closing an applied action", async t => {
  const definition = JSON.parse(readFileSync(new URL("../../apps/gateway/src/commands/cdefensor-quarantine.json", import.meta.url), "utf8"));
  assert.ok(definition.options[0].choices.some(choice => choice.value === "compare"));
  const s = setup(t, { allow: "0", deny: "0" });
  await s.run("apply");
  const saved = s.action();
  assert.equal(saved.status, "applied");
  const reply = await s.run("compare", { disabled: true });
  assert.match(reply, /Proposed state observed/);
  assert.match(reply, /Read-only/);
  assert.ok(!reply.includes(channel));
  assert.doesNotMatch(reply, /allow=|deny=|Apply intent/);
  s.raw.permission_overwrites = [];
  assert.match(await s.run("compare"), /Conflict/);
  s.raw.permission_overwrites = [{ id: member, type: 1, allow: "0", deny: "0" }];
  assert.match(await s.run("compare"), /Original state/);
  assert.deepEqual(s.action(), saved);
  assert.equal(s.writes.length, 1);
  await s.run("reconcile");
  assert.equal(s.action().status, "reconciled");
  assert.match(await s.run("compare"), /denied/);
});

test("compare keeps both uncertain outcomes open across restart without replay", async t => {
  for (const op of ["apply", "release"]) {
    const s = setup(t);
    if (op === "release") await s.run("apply");
    s.lose();
    await s.run(op);
    s.restart();
    const saved = s.action(), writes = s.writes.length;
    assert.equal(saved.status, op + "_unknown");
    assert.match(await s.run("compare"), op === "apply" ? /Proposed state/ : /Original state/);
    assert.deepEqual(s.action(), saved);
    assert.equal(s.writes.length, writes);
  }
});

test("compare denies confirmation flags, changed membership and ownership transfer", async t => {
  const s = setup(t);
  await s.run("apply");
  const saved = s.action();
  for (const options of [{ verified: true }, { verified: false }, { actor: "11" }]) {
    assert.match(await s.run("compare", options), /denied/);
  }
  const joined = s.target.joined_at;
  s.target.joined_at = new Date(Date.parse(joined) + 1).toISOString();
  assert.match(await s.run("compare"), /denied/);
  s.target.joined_at = joined;
  s.onChannel(s.transfer);
  assert.equal(await s.run("compare"), "Restriction unavailable or denied.");
  assert.deepEqual(s.action(), saved);
  assert.equal(s.writes.length, 1);
});

test("calendar rollover cannot authorize restriction application, review or release", async t => {
  t.mock.method(Date, "now", () => Date.parse("2026-03-01T10:00:01.000Z"));
  const s = setup(t);
  const invalid = "2026-02-29T10:00:00.000Z";
  s.target.joined_at = invalid;
  assert.match(await s.run("apply"), /denied/);
  assert.equal(s.action(), null);
  assert.equal(s.writes.length, 0);
  s.target.joined_at = "2026-03-01T11:00:00.000000+01:00";
  await s.run("apply");
  const saved = s.action();
  assert.equal(saved.status, "applied");
  s.target.joined_at = invalid;
  for (const op of ["compare", "reconcile", "release"]) assert.match(await s.run(op), /denied/);
  assert.deepEqual(s.action(), saved);
  assert.equal(s.writes.length, 1);
});
