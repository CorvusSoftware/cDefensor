import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { loadGuard } from "../../apps/gateway/dist/orchestration/guard.js";

const guild = "9007199254740993", other = "9007199254740994";
const now = Date.now();
const event = (id, patch = {}) => ({
  schema_version: 1, event_id: randomUUID(), kind: "member_joined", guild_id: guild,
  member_id: id, occurred_at: new Date(now - 1000).toISOString(), is_bot: false, ...patch,
});
function temp(t) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-observations-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function setup(t) {
  const directory = temp(t);
  const storage = openStorage(directory);
  t.after(() => storage.close());
  for (const id of [guild, other]) {
    storage.registerGuild(id);
    storage.setMemberPolicy(id, 1, "observe", 2, 60);
  }
  return { directory, storage, guard: loadGuard() };
}
function inspect(directory) {
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"), { readOnly: true });
  try {
    const events = db.prepare("SELECT count(*) AS n FROM member_events").get().n;
    const incidents = db.prepare(`
      SELECT o.*, e.guild_id, e.member_id, e.policy_revision FROM member_observations o
      JOIN member_events e USING (event_id) ORDER BY o.decided_at, e.guild_id
    `).all().map(row => ({ ...row }));
    return { events, incidents };
  } finally { db.close(); }
}

test("v4 migration preserves old events without retroactive review proposals", (t) => {
  const directory = temp(t);
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    for (const name of ["001_guilds.sql", "002_guild_exemptions.sql", "003_member_policies.sql", "004_member_events.sql"]) {
      db.exec(readFileSync(new URL("../../database/migrations/" + name, import.meta.url), "utf8"));
    }
    db.prepare("INSERT INTO guilds VALUES (?)").run(guild);
    db.exec("UPDATE member_policies SET raid_mode = 'observe', join_threshold = 2; PRAGMA user_version = 4");
    const e = event("41");
    db.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, 1)").run(e.event_id, guild, e.member_id, e.occurred_at);
  } finally { db.close(); }
  const storage = openStorage(directory);
  try {
    assert.deepEqual(inspect(directory), { events: 1, incidents: [] });
    storage.recordMemberObservation(event("42"), loadGuard(), now);
    assert.equal(inspect(directory).incidents.length, 1);
  } finally { storage.close(); }
});

test("observation is idempotent on restart and expires with its source event", (t) => {
  const { directory, storage, guard } = setup(t);
  storage.recordMemberObservation(event("41"), guard, now);
  const crossing = event("42");
  storage.recordMemberObservation(crossing, guard, now);
  const first = inspect(directory);
  assert.equal(first.incidents.length, 1);
  assert.equal(first.incidents[0].event_id, crossing.event_id);
  storage.close();
  const reopened = openStorage(directory);
  try {
    assert.equal(reopened.recordMemberObservation(event("42"), guard, now).status, "duplicate");
    assert.deepEqual(inspect(directory), first);
    reopened.purgeMemberEvents(now + 86400000);
    assert.deepEqual(inspect(directory), { events: 0, incidents: [] });
  } finally { reopened.close(); }
});

test("counts distinct members and separates tenant, revision and active time window", (t) => {
  const { directory, storage, guard } = setup(t);
  const record = (e) => storage.recordMemberObservation(e, guard, now);
  record(event("41"));
  record(event("41", { occurred_at: new Date(now - 2000).toISOString() }));
  record(event("42", { guild_id: other }));
  record(event("43", { occurred_at: new Date(now - 60000).toISOString() }));
  record(event("44", { occurred_at: new Date(now + 1000).toISOString() }));
  assert.equal(inspect(directory).incidents.length, 0);
  storage.setMemberPolicy(guild, 2, "observe", 2, 60);
  record(event("45"));
  assert.equal(inspect(directory).incidents.length, 0);
  record(event("46"));
  const result = inspect(directory);
  assert.equal(result.incidents.length, 1);
  assert.equal(result.incidents[0].member_id, "46");
  assert.equal(result.incidents[0].policy_revision, 3);
});

test("invalid native response or policy change rolls back the entire observation", (t) => {
  const { directory, storage, guard } = setup(t);
  storage.recordMemberObservation(event("41"), guard, now);
  const crossing = event("42");
  for (const proposal of [
    () => { throw new Error("NATIVE_FAILURE"); },
    () => "review",
    () => { storage.setMemberPolicy(guild, 2, "disabled", 2, 60); return true; },
  ]) {
    assert.throws(() => storage.recordMemberObservation(crossing, { proposeRaidReview: proposal, classifyRaidReview: (...args) => guard.classifyRaidReview(...args) }, now));
    assert.deepEqual(inspect(directory), { events: 1, incidents: [] });
    assert.equal(storage.getMemberPolicy(guild).policy_revision, 2);
  }
  storage.recordMemberObservation(crossing, guard, now);
  assert.equal(inspect(directory).incidents.length, 1);
});

test("disabled, duplicate and out-of-window deliveries never invoke the proposal", (t) => {
  const { directory, storage, guard } = setup(t);
  const first = event("41");
  storage.recordMemberObservation(first, guard, now);
  const forbidden = { proposeRaidReview() { throw new Error("unexpected proposal"); } };
  storage.recordMemberObservation(event("41"), forbidden, now);
  storage.recordMemberObservation(event("42", { occurred_at: new Date(now - 61000).toISOString() }), forbidden, now);
  storage.setMemberPolicy(guild, 2, "disabled", 2, 60);
  storage.recordMemberObservation(event("43"), forbidden, now);
  assert.deepEqual(inspect(directory), { events: 2, incidents: [] });
});

test("classified crossing is persisted with the original evidence and revision", t => {
  const { directory, storage, guard } = setup(t);
  storage.setMemberPolicy(guild, 2, "observe", 10, 10);
  for (let i = 1; i <= 10; i++) storage.recordMemberObservation(event(String(i)), guard, now);
  const rows = inspect(directory).incidents;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].severity, "elevated");
  assert.equal(rows[0].window_seconds, 10);
  assert.equal(rows[0].policy_revision, 3);
  assert.equal(rows[0].recommendation, "review");
  storage.setMemberPolicy(guild, 3, "observe", 2, 60);
  assert.equal(storage.listIncidentReviews(guild, now)[0].severity, "elevated");
});

test("invalid severity or changed policy during classification rolls back the source event", t => {
  const { directory, storage, guard } = setup(t);
  storage.recordMemberObservation(event("41"), guard, now);
  const crossing = event("42");
  for (const classifyRaidReview of [
    () => "critical",
    () => { throw Error("synthetic native failure"); },
    () => { storage.setMemberPolicy(guild, 2, "disabled", 2, 60); return "moderate"; },
  ]) {
    assert.throws(() => storage.recordMemberObservation(crossing, { proposeRaidReview: (...args) => guard.proposeRaidReview(...args), classifyRaidReview }, now));
    assert.deepEqual(inspect(directory), { events: 1, incidents: [] });
    assert.equal(storage.getMemberPolicy(guild).policy_revision, 2);
  }
  storage.recordMemberObservation(crossing, guard, now);
  assert.equal(inspect(directory).incidents[0].severity, "moderate");
});

test("isolated bot arrivals are review-only, idempotent and distinct from raid crossings", t => {
  const { directory, storage, guard } = setup(t);
  const bot = event("41", { is_bot: true });
  storage.recordMemberObservation(bot, guard, now);
  const first = inspect(directory).incidents[0];
  assert.equal(first.reason_code, "BOT_ARRIVAL_OBSERVED");
  assert.equal(first.observed_members, 1);
  assert.equal(first.join_threshold, 2);
  assert.equal(first.severity, "unclassified");
  assert.equal(first.recommendation, "review");
  assert.equal(storage.recordMemberObservation(event("41", { is_bot: true }), guard, now).status, "duplicate");
  storage.recordMemberObservation(event("42", { is_bot: true }), guard, now);
  const incidents = inspect(directory).incidents;
  assert.equal(incidents.length, 2);
  assert.equal(incidents.find(x => x.member_id === "42").reason_code, "RAID_THRESHOLD_EXCEEDED");
  const ack = storage.prepareIncidentReview(guild, first.incident_id, "10", now);
  storage.resolveIncidentReview(guild, ack.action_id, "10", "succeeded", now);
  assert.throws(() => storage.getTimeoutSource(guild, first.incident_id, "10", now));
  assert.equal(storage.getIncidentSource(guild, first.incident_id, now).is_bot, true);
  storage.purgeMemberEvents(now + 86400000);
  assert.equal(inspect(directory).incidents.length, 0);
});

test("bot observations respect mode, active time window and tenant isolation", t => {
  const { directory, storage, guard } = setup(t);
  storage.recordMemberObservation(event("41", { is_bot: true, occurred_at: new Date(now - 61000).toISOString() }), guard, now);
  storage.recordMemberObservation(event("42", { is_bot: true, occurred_at: new Date(now + 1000).toISOString() }), guard, now);
  storage.setMemberPolicy(guild, 2, "disabled", 2, 60);
  storage.recordMemberObservation(event("43", { is_bot: true }), guard, now);
  storage.recordMemberObservation(event("43", { is_bot: true, guild_id: other }), guard, now);
  const incidents = inspect(directory).incidents;
  assert.equal(incidents.length, 1);
  assert.equal(incidents[0].guild_id, other);
  assert.deepEqual(storage.listIncidentReviews(guild, now), []);
  assert.equal(storage.listIncidentReviews(other, now)[0].reason_code, "BOT_ARRIVAL_OBSERVED");
});

test("bot allowlist decisions are revision-bound historical facts without sanction", t => {
  const { storage, guard, directory } = setup(t);
  storage.recordMemberObservation(event("41", { is_bot: true }), guard, now);
  storage.setBotPolicy(guild, 2, "add", "42");
  storage.setBotPolicy(guild, 3, "enable", null);
  storage.recordMemberObservation(event("42", { is_bot: true }), guard, now);
  storage.recordMemberObservation(event("43", { is_bot: true }), guard, now);
  const rows = inspect(directory).incidents;
  assert.equal(rows.find(x => x.member_id === "41").bot_policy_status, "not_evaluated");
  assert.equal(rows.find(x => x.member_id === "42").bot_policy_status, "listed");
  assert.equal(rows.find(x => x.member_id === "43").bot_policy_status, "unlisted");
  assert.equal(rows.find(x => x.member_id === "43").reason_code, "RAID_THRESHOLD_EXCEEDED");
  assert.ok(rows.every(x => x.recommendation === "review"));
  storage.setBotPolicy(guild, 4, "add", "43");
  assert.ok(storage.listIncidentReviews(guild, now).some(x => x.bot_policy_status === "unlisted"));
  storage.recordMemberObservation(event("42", { guild_id: other, is_bot: true }), guard, now);
  assert.equal(storage.listIncidentReviews(other, now)[0].bot_policy_status, "not_evaluated");
  storage.setMemberPolicy(guild, 5, "disabled", 2, 60);
  storage.recordMemberObservation(event("44", { is_bot: true }), guard, now);
  assert.equal(inspect(directory).incidents.length, 4);
});

test("a slightly early delivery cannot silently consume the threshold crossing", t => {
  const { directory, storage, guard } = setup(t);
  const record = (id, offset, arrival) => storage.recordMemberObservation(
    event(id, { occurred_at: new Date(now + offset).toISOString() }), guard, now + arrival);
  record("41", 0, 0);
  record("42", 2, 1);
  assert.equal(inspect(directory).incidents.length, 0);
  record("43", 3, 3);
  assert.equal(inspect(directory).incidents.length, 1);
  storage.processDueMemberObservations(guard, now + 3);
  assert.equal(inspect(directory).incidents.length, 1);
});

test("future arrivals survive restart and are evaluated once, only when due", t => {
  const { directory, storage, guard } = setup(t);
  storage.recordMemberObservation(event("41"), guard, now);
  const future = event("42", { occurred_at: new Date(now + 60000).toISOString() });
  storage.recordMemberObservation(future, guard, now);
  const earlier = event("43", { occurred_at: new Date(now + 500).toISOString() });
  storage.recordMemberObservation(earlier, guard, now);
  storage.close();
  const next = openStorage(directory);
  try {
    assert.equal(next.recordMemberObservation(future, guard, now).status, "duplicate");
    next.processDueMemberObservations(guard, now + 499);
    assert.equal(inspect(directory).incidents.length, 0);
    assert.throws(() => next.processDueMemberObservations({ proposeRaidReview() { throw Error("rollback"); } }, now + 500), /rollback/);
    next.processDueMemberObservations(guard, now + 500);
    next.processDueMemberObservations(guard, now + 501);
    assert.deepEqual(inspect(directory).incidents.map(x => x.member_id), ["43"]);
    next.processDueMemberObservations(guard, now + 60000);
    assert.deepEqual(inspect(directory).incidents.map(x => x.event_id), [
      earlier.event_id, future.event_id,
    ]);
  } finally { next.close(); }
});

test("due bot observations respect policy changes, retention and bounded batches", t => {
  const { directory, storage, guard } = setup(t);
  const futureBot = id => event(String(id), { occurred_at: new Date(now + 1).toISOString(), is_bot: true });
  storage.recordMemberObservation(futureBot(40), guard, now);
  storage.setMemberPolicy(guild, 2, "observe", 100, 60);
  for (let i = 41; i <= 57; i++) storage.recordMemberObservation(futureBot(i), guard, now);
  storage.processDueMemberObservations(guard, now + 1);
  assert.ok(inspect(directory).incidents.length <= 16);
  storage.processDueMemberObservations(guard, now + 1);
  const rows = inspect(directory).incidents;
  assert.equal(rows.length, 17);
  assert.ok(rows.every(row => row.policy_revision === 3 && row.member_id !== "40"));
  storage.purgeMemberEvents(now + 86400001);
  assert.deepEqual(inspect(directory), { events: 0, incidents: [] });
});

test("expired deferred arrivals never trigger late reviews and purge removes pending markers", t => {
  const { directory, storage, guard } = setup(t);
  const queued = id => event(id, { occurred_at: new Date(now + 1).toISOString(), is_bot: true });
  storage.recordMemberObservation(queued("41"), guard, now);
  storage.processDueMemberObservations(guard, now + 60001);
  assert.deepEqual(inspect(directory), { events: 1, incidents: [] });
  const future = event("42", { occurred_at: new Date(now + 61000).toISOString(), is_bot: true });
  storage.recordMemberObservation(future, guard, now + 60001);
  storage.purgeMemberEvents(now + 61000 + 86400000);
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM deferred_member_observations").get().n, 0);
    assert.deepEqual(inspect(directory), { events: 0, incidents: [] });
  } finally { db.close(); }
});
