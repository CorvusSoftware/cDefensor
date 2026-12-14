import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";

const guild = "9007199254740993", other = "9007199254740994", member = "18446744073709551615";
const now = Date.now();
const event = (patch = {}) => ({
  schema_version: 1, event_id: randomUUID(), kind: "member_joined", guild_id: guild,
  member_id: member, occurred_at: new Date(now - 1000).toISOString(), is_bot: false, ...patch,
});
function temp(t) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-events-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function setup(t) {
  const directory = temp(t);
  const storage = openStorage(directory);
  t.after(() => storage.close());
  for (const id of [guild, other]) {
    storage.registerGuild(id);
    storage.setMemberPolicy(id, 1, "observe", 10, 60);
  }
  return { storage, directory };
}
function rows(directory) {
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"), { readOnly: true });
  try { return db.prepare("SELECT * FROM member_events ORDER BY guild_id, occurred_at, member_id").all().map(row => ({ ...row })); }
  finally { db.close(); }
}

test("v3 migration preserves policy and exemptions and creates empty journal", (t) => {
  const directory = temp(t);
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    for (const file of ["001_guilds.sql", "002_guild_exemptions.sql", "003_member_policies.sql"]) {
      db.exec(readFileSync(new URL("../../database/migrations/" + file, import.meta.url), "utf8"));
    }
    db.prepare("INSERT INTO guilds VALUES (?)").run(guild);
    db.prepare("INSERT INTO guild_exemptions VALUES (?, ?, ?)").run(guild, "member", member);
    db.exec("UPDATE member_policies SET raid_mode = 'observe', policy_revision = 7; PRAGMA user_version = 3");
  } finally { db.close(); }
  const storage = openStorage(directory);
  try {
    assert.equal(storage.getMemberPolicy(guild).policy_revision, 7);
    assert.equal(storage.hasExemption(guild, "member", member), true);
    assert.deepEqual(rows(directory), []);
    const value = event();
    assert.deepEqual(storage.recordMemberJoined(value, now), { status: "recorded", event_id: value.event_id });
    assert.equal(rows(directory)[0].policy_revision, 7);
  } finally { storage.close(); }
});

test("persistent deduplication retains original ID and policy revision across restart", (t) => {
  const { storage, directory } = setup(t);
  const first = event();
  assert.equal(storage.recordMemberJoined(first, now).status, "recorded");
  storage.setMemberPolicy(guild, 2, "observe", 20, 60);
  storage.close();
  const next = openStorage(directory);
  try {
    assert.deepEqual(next.recordMemberJoined(event(), now), { status: "duplicate", event_id: first.event_id });
    assert.throws(() => next.recordMemberJoined(event({ is_bot: true }), now), { message: "MEMBER_EVENT_CONFLICT" });
    assert.equal(rows(directory)[0].policy_revision, 2);
    assert.equal(rows(directory).length, 1);
  } finally { next.close(); }
});

test("distinct guilds and distinct join instants are never collapsed", (t) => {
  const { storage, directory } = setup(t);
  const first = event();
  for (const value of [first, event({ guild_id: other }), event({ occurred_at: new Date(now - 2000).toISOString() })]) {
    assert.equal(storage.recordMemberJoined(value, now).status, "recorded");
  }
  assert.equal(rows(directory).length, 3);
  assert.throws(() => storage.recordMemberJoined(event({ event_id: first.event_id, member_id: "42" }), now));
  assert.equal(rows(directory).length, 3);
});

test("disabled policy and out-of-window deliveries do not store member data; retention purges", (t) => {
  const { storage, directory } = setup(t);
  const first = event();
  storage.setMemberPolicy(guild, 2, "disabled", 10, 60);
  assert.equal(storage.recordMemberJoined(first, now).status, "disabled");
  storage.setMemberPolicy(guild, 3, "observe", 10, 60);
  const old = event({ occurred_at: new Date(now - 86400000).toISOString() });
  const future = event({ occurred_at: new Date(now + 60001).toISOString() });
  assert.equal(storage.recordMemberJoined(old, now).status, "outside_window");
  assert.equal(storage.recordMemberJoined(future, now).status, "outside_window");
  assert.deepEqual(rows(directory), []);
  storage.recordMemberJoined(first, now);
  storage.purgeMemberEvents(now + 86400000);
  assert.deepEqual(rows(directory), []);
  assert.equal(storage.recordMemberJoined(first, now + 86400000).status, "outside_window");
});

test("invalid inputs and unknown guild cannot enter the journal", (t) => {
  const { storage, directory } = setup(t);
  for (const patch of [{ schema_version: 2 }, { kind: "other" }, { event_id: "invalid" },
    { member_id: "0" }, { member_id: 42 }, { occurred_at: "2026-02-30T00:00:00.000Z" },
    { is_bot: 1 }, { occurred_at: "2026-01-01T00:00:00Z" }]) {
    assert.throws(() => storage.recordMemberJoined(event(patch), now), { message: "INVALID_MEMBER_EVENT" });
  }
  assert.throws(() => storage.recordMemberJoined(event({ guild_id: "42" }), now), { message: "INVALID_GUILD_ID" });
  assert.deepEqual(rows(directory), []);
});

test("per-guild and total journal capacities refuse new rows without eviction", (t) => {
  const { storage, directory } = setup(t);
  storage.close();
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    const timestamp = event().occurred_at;
    db.exec("BEGIN");
    const insert = db.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, 2)");
    for (let i = 1; i <= 10000; i++) insert.run(randomUUID(), guild, String(i), timestamp);
    db.exec("COMMIT");
  } finally { db.close(); }
  let reopened = openStorage(directory);
  try {
    assert.throws(() => reopened.recordMemberJoined(event(), now), { message: "MEMBER_EVENT_JOURNAL_FULL" });
    assert.equal(reopened.recordMemberJoined(event({ guild_id: other }), now).status, "recorded");
  } finally { reopened.close(); }
  const bulk = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    bulk.exec("BEGIN");
    const addGuild = bulk.prepare("INSERT INTO guilds VALUES (?)");
    const insert = bulk.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, 1)");
    for (let g = 1; g <= 9; g++) {
      addGuild.run(String(g));
      for (let i = 1; i <= (g === 9 ? 9999 : 10000); i++) {
        insert.run(randomUUID(), String(g), String(i), event().occurred_at);
      }
    }
    bulk.exec("COMMIT");
  } finally { bulk.close(); }
  reopened = openStorage(directory);
  try {
    assert.throws(() => reopened.recordMemberJoined(event({ guild_id: other, member_id: "42" }), now),
      { message: "MEMBER_EVENT_JOURNAL_FULL" });
    const later = now + 86400000;
    const fresh = event({ guild_id: other, member_id: "42", occurred_at: new Date(later).toISOString() });
    assert.equal(reopened.recordMemberJoined(fresh, later).status, "recorded");
    const check = new DatabaseSync(join(directory, "cdefensor.sqlite"), { readOnly: true });
    try {
      assert.equal(check.prepare("SELECT count(*) AS n FROM member_events").get().n, 100000 - 256 + 1);
    } finally { check.close(); }
    assert.equal(reopened.recordMemberJoined(fresh, later).status, "duplicate");
    reopened.purgeMemberEvents(later);
    assert.deepEqual(rows(directory).map(row => row.event_id), [fresh.event_id]);
  } finally { reopened.close(); }
});

test("a full member journal reclaims only expired slots before the periodic purge", t => {
  const { storage, directory } = setup(t);
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    db.exec("BEGIN");
    const insert = db.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, 2)");
    for (let i = 1; i <= 10000; i++) {
      insert.run(randomUUID(), guild, String(i), new Date(now - 86400000 + i - 1).toISOString());
    }
    db.exec("COMMIT");
  } finally { db.close(); }
  const fresh = event();
  assert.throws(() => storage.recordMemberJoined(fresh, now - 1), /MEMBER_EVENT_JOURNAL_FULL/);
  assert.equal(storage.recordMemberJoined(fresh, now).status, "recorded");
  assert.equal(storage.recordMemberJoined(fresh, now).status, "duplicate");
  assert.equal(rows(directory).length, 10000);
  assert.equal(rows(directory)[0].member_id, "2");
});

test("expired member data leaves SQLite pages after checkpoint without affecting live rows", t => {
  const { storage, directory } = setup(t);
  const path = join(directory, "cdefensor.sqlite");
  const expired = event({ occurred_at: new Date(now - 60000).toISOString() });
  const live = event();
  storage.recordMemberJoined(expired, now);
  storage.recordMemberJoined(live, now);
  const db = new DatabaseSync(path);
  try {
    const checkpoint = db.prepare("PRAGMA wal_checkpoint(FULL)");
    assert.equal(checkpoint.get().busy, 0);
    assert.ok(readFileSync(path).includes(expired.event_id));
    storage.purgeMemberEvents(now - 60000 + 86400000);
    assert.equal(checkpoint.get().busy, 0);
    const pages = readFileSync(path);
    assert.ok(pages.includes(live.event_id));
    assert.ok(!pages.includes(expired.event_id));
  } finally { db.close(); }
  storage.close();
  const reopened = openStorage(directory);
  try { assert.deepEqual(rows(directory).map(row => row.event_id), [live.event_id]); }
  finally { reopened.close(); }
});

test("WAL drops stale frames on reuse after a reader releases its snapshot", t => {
  const { storage, directory } = setup(t);
  const path = join(directory, "cdefensor.sqlite");
  const reader = new DatabaseSync(path);
  try {
    const expired = event();
    storage.recordMemberJoined(expired, now);
    reader.exec("BEGIN");
    const count = reader.prepare("SELECT count(*) AS n FROM member_events");
    assert.equal(count.get().n, 1);
    storage.purgeMemberEvents(now + 86400000);
    assert.equal(count.get().n, 1);
    assert.equal(rows(directory).length, 0);
    assert.ok(readFileSync(path + "-wal").includes(expired.event_id));
    reader.exec("COMMIT");
    assert.equal(reader.prepare("PRAGMA wal_checkpoint(RESTART)").get().busy, 0);
    storage.registerGuild("42");
    assert.ok(!readFileSync(path + "-wal").includes(expired.event_id));
    assert.ok(storage.hasGuild("42"));
  } finally { reader.close(); }
});

function checkGuildRecovery(t, globalFull) {
  const { storage, directory } = setup(t);
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    db.exec("BEGIN");
    const insert = db.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, 2)");
    const cutoff = now - 86400000;
    const older = new Date(cutoff - 1).toISOString();
    const otherCount = globalFull ? 10000 : 300;
    for (let i = 1; i <= otherCount; i++) insert.run(randomUUID(), other, String(i), older);
    if (globalFull) {
      const addGuild = db.prepare("INSERT INTO guilds VALUES (?)");
      for (let g = 1; g <= 8; g++) {
        addGuild.run(String(g));
        for (let i = 1; i <= 10000; i++) insert.run(randomUUID(), String(g), String(i), older);
      }
    }
    for (let i = 1; i <= 10000; i++) {
      insert.run(randomUUID(), guild, String(i), new Date(i <= 300 ? cutoff : now).toISOString());
    }
    db.exec("COMMIT");
    const count = db.prepare("SELECT count(*) AS n FROM member_events WHERE guild_id = ?");
    const fresh = event({ occurred_at: new Date(now).toISOString() });
    const guard = { proposeRaidReview() { throw new Error("GUARD_FAILURE"); } };
    assert.throws(() => storage.recordMemberObservation(fresh, guard, now), /GUARD_FAILURE/);
    assert.equal(count.get(guild).n, 10000);
    assert.equal(storage.recordMemberJoined(fresh, now).status, "recorded");
    assert.equal(count.get(guild).n, 10000 - 256 + 1);
    assert.equal(count.get(other).n, otherCount);
    const live = db.prepare("SELECT count(*) AS n FROM member_events WHERE guild_id = ? AND occurred_at = ?");
    assert.equal(live.get(guild, fresh.occurred_at).n, 9701);
  } finally { db.close(); }
}

test("guild capacity reclaims one local batch and rolls back on failure", t => checkGuildRecovery(t, false));
test("simultaneous limits require local recovery despite older expirations elsewhere", t => checkGuildRecovery(t, true));
