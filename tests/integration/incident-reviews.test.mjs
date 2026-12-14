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
  cancel = false, fail = false, replyFails = false, cursor = null, transfer = false } = {}) {
  const controller = new AbortController();
  const replies = [];
  let reads = 0;
  const interaction = {
    inGuild: () => true, guildId: guild, user: { id: actor }, locale: "fr",
    client: { rest: { async get(path, { signal }) {
      assert.equal(path, "/guilds/" + guild);
      signal.throwIfAborted();
      if (cancel) controller.abort();
      if (fail) throw new Error("synthetic API failure");
      return { id: responseGuild, owner_id: ++reads === 2 && transfer ? "99" : owner };
    } } },
    options: { getString: (name) => ({ operation, id, cursor })[name] },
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

function addCorrelated(directory, g, revision, at, member, window = 60) {
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  const id = randomUUID(), event = randomUUID(), stamp = new Date(at).toISOString();
  try {
    db.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, ?)").run(event, g, member, stamp, revision);
    db.prepare(`INSERT INTO member_observations (incident_id, decision_id, event_id, decided_at,
      recommendation, reason_code, observed_members, join_threshold, window_seconds, severity)
      VALUES (?, ?, ?, ?, 'review', 'RAID_THRESHOLD_EXCEEDED', 2, 2, ?, 'moderate')`).run(id, randomUUID(), event, stamp, window);
    return id;
  } finally { db.close(); }
}

function collect(storage, g = guild, at = now) {
  const entries = [];
  let cursor = null;
  for (let i = 0; i < 10; i++) {
    const page = storage.pageIncidentReviews(g, cursor, at);
    assert.ok(page.entries.length <= 5);
    entries.push(...page.entries);
    cursor = page.next_cursor;
    if (cursor === null) return entries;
  }
  throw Error("pagination did not terminate");
}

test("correlation uses fixed time buckets, tenant, revision and window without merging incidents", t => {
  const { directory, storage } = setup(t);
  const at = Math.floor(now / 300000) * 300000 - 600000;
  const first = addCorrelated(directory, guild, 1, at, "101");
  const second = addCorrelated(directory, guild, 1, at + 299999, "102");
  const next = addCorrelated(directory, guild, 1, at + 300000, "103");
  const revision = addCorrelated(directory, guild, 2, at, "104");
  const wider = addCorrelated(directory, guild, 1, at, "105", 600);
  const foreign = addCorrelated(directory, other, 1, at, "101");
  const local = collect(storage);
  const entry = id => local.find(x => x.incident_id === id);
  assert.deepEqual(entry(first).correlation, { policy_revision: 1, window_seconds: 300,
    start: new Date(at).toISOString(), related_count: 2 });
  assert.deepEqual(entry(second).correlation, entry(first).correlation);
  for (const id of [next, revision, wider]) assert.equal(entry(id).correlation.related_count, 1);
  assert.ok(!entry(foreign));
  assert.equal(collect(storage, other).find(x => x.incident_id === foreign).correlation.related_count, 1);
  assert.notEqual(storage.prepareIncidentReview(guild, first, owner, now).action_id,
    storage.prepareIncidentReview(guild, second, owner, now).action_id);
});

test("keyset pages retain the complete group count across ties and preserve individual IDs", t => {
  const { directory, storage, incident } = setup(t);
  const at = Math.floor(now / 300000) * 300000 - 600000;
  const ids = Array.from({ length: 8 }, (_, i) => addCorrelated(directory, guild, 2, at, String(200 + i)));
  const entries = collect(storage);
  assert.deepEqual(entries.map(x => x.incident_id), [...ids].sort().reverse().concat(incident));
  assert.equal(new Set(entries.map(x => x.incident_id)).size, 9);
  for (const row of entries.slice(0, 8)) assert.equal(row.correlation.related_count, 8);
  const page = storage.pageIncidentReviews(guild, null, now);
  assert.ok(page.next_cursor);
  const foreignPage = storage.pageIncidentReviews(other, page.next_cursor, now);
  assert.ok(foreignPage.entries.every(x => !ids.includes(x.incident_id)));
  for (const cursor of ["bad", "3|0|" + new Date(at).toISOString() + "|" + ids[0],
    "0|0|2026-02-30T00:00:00.000Z|" + ids[0], "0|0|" + new Date(now + 1).toISOString() + "|" + ids[0]]) {
    assert.throws(() => storage.pageIncidentReviews(guild, cursor, now), { message: "INVALID_REVIEW_CONTEXT" });
  }
});

test("correlation excludes expired evidence before physical purge", t => {
  const { directory, storage } = setup(t);
  const at = Math.floor((now - 3600000) / 300000) * 300000;
  const first = addCorrelated(directory, guild, 3, at, "301");
  const second = addCorrelated(directory, guild, 3, at + 1000, "302");
  const future = at + 86400000;
  const entries = collect(storage, guild, future);
  assert.ok(!entries.some(x => x.incident_id === first));
  assert.equal(entries.find(x => x.incident_id === second).correlation.related_count, 1);
});

test("owner incident pages expose bounded correlation context and recheck ownership", async t => {
  const { directory, storage } = setup(t);
  const at = Math.floor(now / 300000) * 300000 - 600000;
  const ids = Array.from({ length: 6 }, (_, i) => addCorrelated(directory, guild, 2, at, String(400 + i)));
  const list = command(storage);
  await list.run();
  const content = list.replies[1].content;
  assert.match(content, /Observations liées: 6/);
  assert.match(content, /Regroupement temporel uniquement/);
  assert.ok(content.length < 2000);
  const cursor = content.match(/Curseur suivant: ([^\n]+)/)?.[1];
  assert.ok(cursor);
  const second = command(storage, { cursor });
  await second.run();
  assert.ok(second.replies[1].content.includes([...ids].sort()[0]));
  const transferred = command(storage, { transfer: true });
  await transferred.run();
  assert.equal(transferred.replies[1].content, "Revue indisponible.");
  const invalid = command(storage, { cursor: "invalid" });
  await invalid.run();
  assert.equal(invalid.replies[1].content, "Revue indisponible.");
  const wrongOperation = command(storage, { operation: "prepare", id: ids[0], cursor });
  await wrongOperation.run();
  assert.deepEqual(rows(directory), []);
});

test("v10 migration preserves reviewed incidents and their cascading retention", t => {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-bot-observation-migration-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"), { enableForeignKeyConstraints: true });
  const event = randomUUID(), incident = randomUUID(), decision = randomUUID(), action = randomUUID();
  const stamp = new Date(now - 1000).toISOString();
  try {
    for (const name of ["001_guilds.sql", "002_guild_exemptions.sql", "003_member_policies.sql",
      "004_member_events.sql", "005_member_observations.sql", "006_incident_reviews.sql", "007_manual_timeouts.sql",
      "008_quarantine_plans.sql", "009_quarantine_actions.sql", "010_incident_triage.sql"]) {
      db.exec(readFileSync(new URL("../../database/migrations/" + name, import.meta.url), "utf8"));
    }
    db.prepare("INSERT INTO guilds VALUES (?)").run(guild);
    db.prepare("INSERT INTO member_events VALUES (?, ?, '42', ?, 0, 1)").run(event, guild, stamp);
    db.prepare("INSERT INTO member_observations VALUES (?, ?, ?, ?, 'review', 'RAID_THRESHOLD_EXCEEDED', 2, 2, 60, 'moderate')")
      .run(incident, decision, event, stamp);
    db.prepare("INSERT INTO incident_reviews VALUES (?, ?, ?, ?, 'succeeded', ?, ?)").run(action, incident, owner, stamp, owner, stamp);
    db.exec("PRAGMA user_version = 10");
  } finally { db.close(); }
  const storage = openStorage(directory);
  try {
    const row = storage.listIncidentReviews(guild, now)[0];
    assert.equal(row.incident_id, incident);
    assert.equal(row.severity, "moderate");
    assert.deepEqual(row.review, { action_id: action, status: "succeeded" });
    const check = new DatabaseSync(join(directory, "cdefensor.sqlite"), { readOnly: true });
    try {
      assert.equal(check.prepare("SELECT decision_id FROM member_observations").get().decision_id, decision);
      assert.deepEqual(check.prepare("PRAGMA foreign_key_check").all(), []);
    } finally { check.close(); }
    storage.purgeMemberEvents(now + 86400000);
    assert.deepEqual(rows(directory), []);
  } finally { storage.close(); }
});

test("standalone bot observations appear as factual review and support existing bounded audit", async t => {
  const { directory, storage } = setup(t);
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  const incident = randomUUID(), event = randomUUID(), joined = now - 120000;
  try {
    db.prepare("INSERT INTO member_events VALUES (?, ?, '101', ?, 1, 2)").run(event, guild, new Date(joined).toISOString());
    db.prepare(`INSERT INTO member_observations (incident_id, decision_id, event_id, decided_at,
      recommendation, reason_code, observed_members, join_threshold, window_seconds, severity)
      VALUES (?, ?, ?, ?, 'review', 'BOT_ARRIVAL_OBSERVED', 1, 10, 60, 'unclassified')`)
      .run(incident, randomUUID(), event, new Date(joined).toISOString());
  } finally { db.close(); }
  const list = command(storage);
  await list.run();
  assert.match(list.replies[1].content, /Arrivée de bot observée/);
  const calls = [], replies = [];
  const interaction = { guildId: guild, inGuild: () => true, user: { id: owner }, locale: "fr",
    client: { user: { id: "13" }, rest: { async get(path, { signal }) {
      signal.throwIfAborted(); calls.push(path);
      if (path === "/guilds/" + guild) return { id: guild, owner_id: owner };
      assert.equal(path, "/guilds/" + guild + "/audit-logs");
      return { audit_log_entries: [{ id: String((BigInt(joined) - 1420070400000n) << 22n),
        action_type: 28, target_id: "101", user_id: "11" }] };
    } } }, options: { getString: name => ({ operation: "audit", id: incident })[name] },
    deferReply: async value => replies.push(value), editReply: async value => replies.push(value) };
  await handleIncidents(interaction, storage, new AbortController().signal, () => true);
  assert.match(replies[1].content, /ID acteur: 11/);
  assert.match(replies[1].content, /aucune preuve/);
  assert.equal(calls.length, 3);
  assert.deepEqual(rows(directory), []);
});
