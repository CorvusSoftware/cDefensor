import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { handleIncidents } from "../../apps/gateway/dist/commands/incidents.js";

const guild = "9007199254740993", other = "9007199254740994", owner = "10";
const now = Date.now();
function setup(t, botSource = false) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-review-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // Construct a v5 database with an existing review proposal; no retroactive action.
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  const ids = [];
  try {
    for (const migration of ["001_guilds.sql", "002_guild_exemptions.sql", "003_member_policies.sql",
      "004_member_events.sql", "005_member_observations.sql"]) {
      db.exec(readFileSync(new URL("../../database/migrations/" + migration, import.meta.url), "utf8"));
    }
    db.exec("PRAGMA user_version = 5");
    for (const id of [guild, other]) {
      db.prepare("INSERT INTO guilds VALUES (?)").run(id);
      const event = randomUUID(), incident = randomUUID();
      ids.push(incident);
      db.prepare("INSERT INTO member_events VALUES (?, ?, '42', ?, ?, 1)").run(event, id, new Date(now - (botSource ? 120000 : 1000)).toISOString(), Number(botSource));
      db.prepare("INSERT INTO member_observations (incident_id, decision_id, event_id, decided_at, recommendation, reason_code, observed_members, join_threshold, window_seconds) VALUES (?, ?, ?, ?, 'review', 'RAID_THRESHOLD_EXCEEDED', 2, 2, 60)")
        .run(incident, randomUUID(), event, new Date(now).toISOString());
    }
  } finally { db.close(); }
  const storage = openStorage(directory);
  t.after(() => storage.close());
  return { directory, storage, incident: ids[0], foreign: ids[1] };
}
function rows(directory) {
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"), { readOnly: true });
  try { return db.prepare("SELECT * FROM incident_reviews").all().map(row => ({ ...row })); }
  finally { db.close(); }
}

test("v5 migration preserves incidents and scopes discovery without creating actions", (t) => {
  const { directory, storage, incident, foreign } = setup(t);
  assert.deepEqual(rows(directory), []);
  assert.equal(storage.listIncidentReviews(guild, now)[0].incident_id, incident);
  assert.equal(storage.listIncidentReviews(guild, now)[0].review, null);
  assert.equal(storage.listIncidentReviews(guild, now)[0].severity, "unclassified");
  assert.equal(storage.listIncidentReviews(other, now)[0].incident_id, foreign);
  assert.deepEqual(storage.listIncidentReviews("42", now), []);
  assert.throws(() => storage.prepareIncidentReview(guild, foreign, owner, now), { message: "REVIEW_UNAVAILABLE" });
  assert.deepEqual(rows(directory), []);
});

test("pending intent retains stable ID after restart and explicit confirmation is idempotent", (t) => {
  const { directory, storage, incident } = setup(t);
  const prepared = storage.prepareIncidentReview(guild, incident, owner, now);
  assert.equal(prepared.status, "pending");
  assert.deepEqual(storage.prepareIncidentReview(guild, incident, owner, now), prepared);
  storage.close();
  const next = openStorage(directory);
  try {
    assert.deepEqual(next.prepareIncidentReview(guild, incident, owner, now), prepared);
    assert.throws(() => next.resolveIncidentReview(other, prepared.action_id, owner, "succeeded", now), { message: "REVIEW_UNAVAILABLE" });
    assert.equal(rows(directory)[0].status, "pending");
    const result = next.resolveIncidentReview(guild, prepared.action_id, "11", "succeeded", now + 1);
    assert.equal(result.status, "succeeded");
    assert.deepEqual(next.resolveIncidentReview(guild, prepared.action_id, owner, "succeeded", now + 2), result);
    assert.equal(rows(directory)[0].prepared_by, owner);
    assert.equal(rows(directory)[0].resolved_by, "11");
    assert.throws(() => next.resolveIncidentReview(guild, prepared.action_id, owner, "cancelled", now + 3),
      { message: "REVIEW_STATE_CONFLICT" });
    assert.equal(rows(directory).length, 1);
  } finally { next.close(); }
});

test("cancellation is terminal; expired observations and pending reviews purge together", (t) => {
  const { directory, storage, incident, foreign } = setup(t);
  const a = storage.prepareIncidentReview(guild, incident, owner, now);
  const b = storage.prepareIncidentReview(other, foreign, owner, now);
  storage.resolveIncidentReview(guild, a.action_id, owner, "cancelled", now);
  assert.throws(() => storage.resolveIncidentReview(guild, a.action_id, owner, "succeeded", now),
    { message: "REVIEW_STATE_CONFLICT" });
  const expired = now + 86400000;
  assert.throws(() => storage.resolveIncidentReview(other, b.action_id, owner, "succeeded", expired),
    { message: "REVIEW_UNAVAILABLE" });
  storage.purgeMemberEvents(expired);
  assert.deepEqual(rows(directory), []);
  assert.deepEqual(storage.listIncidentReviews(guild, expired), []);
});

function command(storage, { operation = "list", id = null, actor = owner, responseGuild = guild,
  cancel = false, fail = false, replyFails = false } = {}) {
  const controller = new AbortController();
  const replies = [];
  const interaction = {
    inGuild: () => true, guildId: guild, user: { id: actor }, locale: "fr",
    client: { rest: { async get(path, { signal }) {
      assert.equal(path, "/guilds/" + guild);
      signal.throwIfAborted();
      if (cancel) controller.abort();
      if (fail) throw new Error("synthetic API failure");
      return { id: responseGuild, owner_id: owner };
    } } },
    options: { getString: (name) => ({ operation, id })[name] },
    deferReply: async (value) => replies.push(value),
    editReply: async (value) => { if (replyFails) throw new Error("synthetic reply failure"); replies.push(value); },
  };
  return { replies, run: () => handleIncidents(interaction, storage, controller.signal, () => true) };
}

test("owner lists, prepares and confirms using distinct incident and action IDs", async (t) => {
  const { directory, storage, incident, foreign } = setup(t);
  const list = command(storage);
  await list.run();
  assert.equal(list.replies[0].flags, 64);
  assert.ok(list.replies[1].content.includes(incident));
  assert.ok(!list.replies[1].content.includes(foreign));
  const prepare = command(storage, { operation: "prepare", id: incident, replyFails: true });
  await assert.rejects(prepare.run());
  const pending = rows(directory)[0];
  assert.equal(pending.status, "pending");
  const retry = command(storage, { operation: "prepare", id: incident });
  await retry.run();
  assert.ok(retry.replies[1].content.includes(pending.action_id));
  const confirm = command(storage, { operation: "confirm", id: pending.action_id });
  await confirm.run();
  assert.match(confirm.replies[1].content, /Acquitté/);
  assert.match(confirm.replies[1].content, /aucune sanction Discord/);
  assert.deepEqual(confirm.replies[1].allowedMentions, { parse: [] });
  assert.equal(rows(directory)[0].status, "succeeded");
});

test("non-owner, cross-guild response, REST failure and cancellation cannot create intent", async (t) => {
  const { directory, storage, incident, foreign } = setup(t);
  for (const options of [{ actor: "11" }, { responseGuild: other }, { cancel: true },
    { fail: true }, { id: foreign }, { id: "invalid" }]) {
    const c = command(storage, { operation: "prepare", id: incident, ...options });
    await c.run();
    assert.deepEqual(rows(directory), []);
    if (options.actor) assert.match(c.replies[1].content, /Seul le propriétaire/);
    if (options.cancel) assert.equal(c.replies.length, 1);
  }
  const prepared = storage.prepareIncidentReview(guild, incident, owner, now);
  await command(storage, { operation: "confirm", id: prepared.action_id, actor: "11" }).run();
  assert.equal(rows(directory)[0].status, "pending");
});

test("incident audit reads only the source guild, rechecks owner and persists no actor", async (t) => {
  const { directory, storage, incident, foreign } = setup(t, true);
  const calls = [], replies = [];
  const time = now - 120000;
  const auditId = String((BigInt(time) - 1420070400000n) << 22n);
  async function run(id, owners = [owner, owner], cancel = false) {
    calls.length = 0;
    replies.length = 0;
    let reads = 0;
    const controller = new AbortController();
    const interaction = {
      inGuild: () => true, guildId: guild, user: { id: owner }, locale: "fr",
      client: { user: { id: "13" }, rest: { async get(path, { signal }) {
        calls.push(path);
        signal.throwIfAborted();
        if (path === "/guilds/" + guild) return { id: guild, owner_id: owners[Math.min(reads++, owners.length - 1)] };
        assert.equal(path, "/guilds/" + guild + "/audit-logs");
        if (cancel) controller.abort();
        return { audit_log_entries: [{ id: auditId, action_type: 28, target_id: "42", user_id: "11" }] };
      } } },
      options: { getString: (name) => ({ operation: "audit", id })[name] },
      deferReply: async (value) => replies.push(value),
      editReply: async (value) => replies.push(value),
    };
    await handleIncidents(interaction, storage, controller.signal, () => true);
  }
  await run(incident);
  assert.match(replies[1].content, /ID acteur: 11/);
  assert.match(replies[1].content, /aucune preuve/);
  assert.deepEqual(calls, ["/guilds/" + guild, "/guilds/" + guild + "/audit-logs", "/guilds/" + guild]);
  await run(incident, [owner, "12"]);
  assert.match(replies[1].content, /Seul le propriétaire/);
  assert.doesNotMatch(replies[1].content, /11/);
  await run(foreign);
  assert.deepEqual(calls, ["/guilds/" + guild]);
  assert.match(replies[1].content, /Revue indisponible/);
  await run(incident, [owner, owner], true);
  assert.equal(replies.length, 1);
  assert.deepEqual(rows(directory), []);
});

test("incident queue orders unresolved before terminal, then severity, then recency", t => {
  const { directory, storage, incident, foreign } = setup(t);
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  const ids = [];
  try {
    for (const [severity, offset, status] of [["elevated", 3000, null], ["moderate", 2000, "pending"],
      ["elevated", 1000, "succeeded"], ["moderate", 500, null]]) {
      const e = randomUUID(), id = randomUUID(), at = new Date(now - offset).toISOString();
      ids.push(id);
      db.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, 1)").run(e, guild, String(100 + ids.length), at);
      db.prepare(`INSERT INTO member_observations (incident_id, decision_id, event_id, decided_at,
        recommendation, reason_code, observed_members, join_threshold, window_seconds, severity)
        VALUES (?, ?, ?, ?, 'review', 'RAID_THRESHOLD_EXCEEDED', 10, 10, 10, ?)`).run(id, randomUUID(), e, at, severity);
      if (status) db.prepare("INSERT INTO incident_reviews VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), id, owner, at, status, status === "pending" ? null : owner, status === "pending" ? null : at);
    }
  } finally { db.close(); }
  assert.deepEqual(storage.listIncidentReviews(guild, now).map(x => x.incident_id),
    [ids[0], ids[3], ids[1], incident, ids[2]]);
  assert.deepEqual(storage.listIncidentReviews(other, now).map(x => x.incident_id), [foreign]);
});
