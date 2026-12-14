import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { handleManualTimeout } from "../../apps/gateway/dist/commands/manual-timeout.js";

const guild = "9007199254740993", owner = "10", target = "42", bot = "13";
function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-manual-timeout-"));
  let storage = openStorage(directory);
  t.after(() => { storage.close(); rmSync(directory, { recursive: true, force: true }); });
  const now = Date.now(), joined = new Date(now - 1000).toISOString();
  const incident = randomUUID(), event = randomUUID();
  storage.registerGuild(guild);
  storage.setMemberPolicy(guild, 1, "observe", 2, 60);
  storage.close();
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    db.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, 2)").run(event, guild, target, joined);
    db.prepare("INSERT INTO member_observations VALUES (?, ?, ?, ?, 'review', 'RAID_THRESHOLD_EXCEEDED', 2, 2, 60)")
      .run(incident, randomUUID(), event, new Date(now).toISOString());
  } finally { db.close(); }
  storage = openStorage(directory);
  const review = storage.prepareIncidentReview(guild, incident, owner);
  storage.resolveIncidentReview(guild, review.action_id, owner, "succeeded");
  const roles = [{ id: guild, position: 0, permissions: "0" }, { id: "100", position: 3, permissions: "1099511627776" }];
  const raw = { user: { id: target }, joined_at: joined, roles: [], communication_disabled_until: null };
  const writes = [], replies = [];
  let lose = false;
  const rest = {
    async get(path, { signal }) {
      signal.throwIfAborted();
      if (path === "/guilds/" + guild) return { id: guild, owner_id: owner };
      if (path.endsWith("/roles")) return roles;
      if (path.endsWith("/" + owner)) return { user: { id: owner }, roles: [] };
      if (path.endsWith("/" + bot)) return { user: { id: bot }, roles: ["100"] };
      if (path.endsWith("/" + target)) return { ...raw };
      throw Error("unexpected route");
    },
    async patch(path, { body }) {
      assert.equal(path, "/guilds/" + guild + "/members/" + target);
      writes.push(body);
      raw.communication_disabled_until = body.communication_disabled_until;
      if (lose) throw Error("synthetic transport loss");
      return { ...raw };
    },
  };
  async function run(operation, id, options = {}) {
    replies.length = 0;
    const interaction = {
      inGuild: () => true, guildId: guild, user: { id: options.actor ?? owner }, locale: "en",
      client: { user: { id: bot }, rest },
      options: { getString: name => ({ operation, id, member: operation === "prepare" ? target : null })[name],
        getBoolean: () => operation === "confirm" ? (options.verified ?? true) : null },
      deferReply: async () => {}, editReply: async value => replies.push(value.content),
    };
    await handleManualTimeout(interaction, storage, options.disabled ? undefined : guild, new AbortController().signal, () => true);
    return replies[0];
  }
  const action = () => {
    const read = new DatabaseSync(join(directory, "cdefensor.sqlite"), { readOnly: true });
    try { return read.prepare("SELECT * FROM manual_timeouts").get(); } finally { read.close(); }
  };
  return { incident, raw, writes, run, action, storage: () => storage, lose: () => { lose = true; },
    restart: () => { storage.close(); storage = openStorage(directory); } };
}

test("disabled by default and non-owner or unverified command cannot dispatch", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident, { disabled: true });
  await s.run("prepare", s.incident, { actor: "11" });
  assert.equal(s.action(), undefined);
  await s.run("prepare", s.incident);
  const row = s.action();
  assert.equal(row.status, "pending");
  await s.run("confirm", row.action_id, { verified: false });
  await s.run("confirm", row.action_id, { disabled: true });
  assert.equal(s.writes.length, 0);
});

test("prepared intent survives restart, one confirmed mutation and stable result", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const row = s.action();
  s.restart();
  await s.run("prepare", s.incident);
  assert.equal(s.action().action_id, row.action_id);
  await s.run("confirm", row.action_id);
  assert.equal(s.action().status, "succeeded");
  assert.equal(s.action().resolved_by, owner);
  assert.ok(s.action().resolved_ms >= s.action().created_ms);
  assert.equal(s.writes.length, 1);
  assert.equal(s.writes[0].communication_disabled_until, s.action().requested_until);
  await s.run("confirm", row.action_id);
  assert.equal(s.writes.length, 1);
});

test("lost response remains unknown across restart; reconcile reads only, never replays", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const row = s.action();
  s.lose();
  await s.run("confirm", row.action_id);
  assert.equal(s.action().status, "unknown");
  s.restart();
  await s.run("confirm", row.action_id);
  assert.equal(s.writes.length, 1);
  await s.run("reconcile", row.action_id, { disabled: true });
  assert.equal(s.action().status, "reconciled");
  assert.equal(s.action().outcome, "MATCHED");
  assert.equal(s.action().resolved_by, owner);
  assert.equal(s.writes.length, 1);
});

test("new exemption, existing timeout, rejoin and changed policy block confirmation", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const row = s.action(), joined = s.raw.joined_at;
  s.storage().setExemption(guild, "member", target, true);
  await s.run("confirm", row.action_id);
  s.storage().setExemption(guild, "member", target, false);
  s.raw.communication_disabled_until = new Date(Date.now() + 120000).toISOString();
  await s.run("confirm", row.action_id);
  s.raw.communication_disabled_until = null;
  s.raw.joined_at = new Date().toISOString();
  await s.run("confirm", row.action_id);
  s.raw.joined_at = joined;
  s.storage().setMemberPolicy(guild, 2, "disabled", 2, 60);
  await s.run("confirm", row.action_id);
  assert.equal(s.writes.length, 0);
  assert.equal(s.action().status, "pending");
});

test("claim without effect is durable unknown and does not expire with incident source", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const row = s.action();
  s.storage().claimManualTimeout(guild, row.action_id, owner, Date.now());
  s.restart();
  await s.run("confirm", row.action_id);
  assert.equal(s.writes.length, 0);
  const future = Date.now() + 86400001;
  s.storage().purgeMemberEvents(future);
  s.storage().purgeManualTimeouts(future);
  assert.equal(s.action().status, "unknown");
});

test("expired pending action cannot dispatch and terminal history is retained from resolution", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const row = s.action();
  const expired = row.created_ms + 120001;
  s.storage().purgeManualTimeouts(expired);
  assert.equal(s.action().status, "failed");
  assert.equal(s.action().outcome, "EXPIRED");
  assert.equal(s.action().resolved_by, null);
  assert.equal(s.action().resolved_ms, expired);
  await s.run("confirm", row.action_id);
  assert.equal(s.writes.length, 0);
  s.storage().purgeManualTimeouts(expired + 86400000);
  assert.equal(s.action().status, "failed");
  s.storage().purgeManualTimeouts(expired + 86400001);
  assert.equal(s.action(), undefined);
});
