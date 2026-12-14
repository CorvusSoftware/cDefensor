import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { handleActionAudit } from "../../apps/gateway/dist/commands/action-audit.js";

const guild = "9007199254740993", other = "9007199254740994", owner = "10", target = "18446744073709551615";
const DAY = 86400000;
const now = Date.now();
function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-audit-"));
  let storage = openStorage(directory);
  t.after(() => { storage.close(); rmSync(directory, { recursive: true, force: true }); });
  for (const id of [guild, other]) storage.registerGuild(id);
  storage.close();
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  const ids = {};
  const time = now - 1000;
  try {
    for (const [label, g] of [["local", guild], ["foreign", other]]) {
      const event = randomUUID(), incident = randomUUID(), review = randomUUID(), timeout = randomUUID(), restriction = randomUUID();
      ids[label] = { review, timeout, restriction };
      db.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, 1)").run(event, g, target, new Date(time - 1000).toISOString());
      db.prepare("INSERT INTO member_observations (incident_id, decision_id, event_id, decided_at, recommendation, reason_code, observed_members, join_threshold, window_seconds) VALUES (?, ?, ?, ?, 'review', 'RAID_THRESHOLD_EXCEEDED', 2, 2, 60)")
        .run(incident, randomUUID(), event, new Date(time).toISOString());
      db.prepare("INSERT INTO incident_reviews VALUES (?, ?, ?, ?, 'succeeded', ?, ?)")
        .run(review, incident, owner, new Date(time).toISOString(), "11", new Date(time).toISOString());
      db.prepare(`
        INSERT INTO manual_timeouts (action_id, incident_id, guild_id, member_id, joined_at, policy_revision,
          prepared_by, created_ms, requested_until, status, resolved_by, resolved_ms, outcome)
        VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'succeeded', ?, ?, 'MATCHED')
      `).run(timeout, incident, g, target, new Date(time - 1000).toISOString(), owner, time - 100,
        new Date(time + 60000).toISOString(), "12", time);
      db.prepare(`
        INSERT INTO quarantine_actions (action_id, guild_id, channel_id, member_id, joined_at, policy_revision,
          planned_allow, planned_deny, applied_by, created_ms, release_by, release_ms, updated_by, updated_ms, status)
        VALUES (?, ?, '99', ?, ?, 1, '0', '2048', ?, ?, ?, ?, ?, ?, 'released')
      `).run(restriction, g, target, new Date(time - 1000).toISOString(), owner, time - 200, "13", time, "13", time);
    }
    // Six additional actions share a timestamp; the cursor must disambiguate by ID.
    const add = db.prepare(`
      INSERT INTO manual_timeouts (action_id, incident_id, guild_id, member_id, joined_at, policy_revision,
        prepared_by, created_ms, status, resolved_ms, outcome)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, 'failed', ?, 'EXPIRED')
    `);
    for (let i = 0; i < 6; i++) add.run(randomUUID(), randomUUID(), guild, String(100 + i),
      new Date(time - 1000).toISOString(), owner, time - 120001, time);
    // Unresolved action remains visible after ordinary history retention.
    ids.unknown = randomUUID();
    db.prepare(`
      INSERT INTO manual_timeouts (action_id, incident_id, guild_id, member_id, joined_at, policy_revision,
        prepared_by, created_ms, requested_until, status)
      VALUES (?, ?, ?, '200', ?, 1, ?, ?, ?, 'unknown')
    `).run(ids.unknown, randomUUID(), guild, new Date(now - 2 * DAY).toISOString(),
      owner, now - 2 * DAY, new Date(now - 2 * DAY + 60000).toISOString());
  } finally { db.close(); }
  storage = openStorage(directory);
  return { ids, directory, storage: () => storage, restart() { storage.close(); storage = openStorage(directory); } };
}
function all(storage, g = guild, at = now) {
  let cursor = null;
  const entries = [];
  for (let i = 0; i < 10; i++) {
    const page = storage.listActionAudit(g, cursor, at);
    assert.ok(page.entries.length <= 5);
    entries.push(...page.entries);
    cursor = page.next_cursor;
    if (!cursor) return entries;
  }
  throw Error("pagination did not terminate");
}

test("unified history includes terminal states and stable pagination for equal timestamps", t => {
  const s = setup(t), rows = all(s.storage());
  assert.equal(rows.length, 10);
  assert.equal(new Set(rows.map(r => r.action_id)).size, rows.length);
  assert.deepEqual(rows.slice(0, -1), [...rows.slice(0, -1)].sort((a,b) =>
    b.changed_ms - a.changed_ms || a.kind.localeCompare(b.kind) || a.action_id.localeCompare(b.action_id)));
  assert.equal(rows.find(r => r.action_id === s.ids.local.review).actor_id, "11");
  assert.equal(rows.find(r => r.action_id === s.ids.local.timeout).actor_id, "12");
  assert.equal(rows.find(r => r.action_id === s.ids.local.restriction).actor_id, "13");
  assert.equal(rows.filter(r => r.status === "failed" && r.actor_id === null).length, 6);
  assert.equal(rows.at(-1).action_id, s.ids.unknown);
  s.restart();
  assert.deepEqual(all(s.storage()), rows);
});

test("tenant isolation and minimized projection hold even with a foreign cursor", t => {
  const s = setup(t), foreign = all(s.storage(), other);
  assert.equal(foreign.length, 3);
  assert.deepEqual(new Set(foreign.map(r => r.action_id)), new Set(Object.values(s.ids.foreign)));
  const cursor = [foreign[0].changed_ms, foreign[0].kind, foreign[0].action_id].join(":");
  for (const row of s.storage().listActionAudit(guild, cursor, now).entries) {
    assert.ok(!Object.values(s.ids.foreign).includes(row.action_id));
    assert.deepEqual(Object.keys(row).sort(), ["action_id", "actor_id", "changed_ms", "kind", "status"]);
    assert.ok(!JSON.stringify(row).includes(target));
  }
  assert.deepEqual(all(s.storage(), "77"), []);
});

test("expired terminal history is hidden before purge and unknown is retained", t => {
  const s = setup(t), future = now + DAY + 1;
  assert.deepEqual(all(s.storage(), guild, future).map(r => r.action_id), [s.ids.unknown]);
  s.storage().purgeMemberEvents(future);
  s.storage().purgeManualTimeouts(future);
  s.storage().purgeQuarantineActions(future);
  assert.deepEqual(all(s.storage(), guild, future).map(r => r.action_id), [s.ids.unknown]);
});

test("malformed cursor and clocks fail closed", t => {
  const s = setup(t);
  for (const cursor of ["", "x", "0:review:" + s.ids.local.review, "1:other:" + s.ids.local.review,
    "1:review:invalid", (now + 1) + ":review:" + s.ids.local.review, "x".repeat(65)]) {
    assert.throws(() => s.storage().listActionAudit(guild, cursor, now), { message: "AUDIT_UNAVAILABLE" });
  }
  assert.throws(() => s.storage().listActionAudit("0", null, now));
  assert.throws(() => s.storage().listActionAudit(guild, null, NaN));
});

test("owner audit is private, rechecks ownership, suppresses cancellation and raw errors", async t => {
  const s = setup(t);
  async function run({ actor = owner, transfer = false, cancel = false, fail = false, cursor = null, filter = null } = {}) {
    const controller = new AbortController(), replies = [];
    let reads = 0;
    const interaction = { guildId: guild, inGuild: () => true, user: { id: actor }, locale: "fr",
      client: { rest: { async get(path, { signal }) {
        assert.equal(path, "/guilds/" + guild);
        signal.throwIfAborted();
        if (fail) throw Error("synthetic private raw error");
        if (++reads === 2 && cancel) controller.abort();
        return { id: guild, owner_id: reads === 2 && transfer ? "99" : owner };
      } } }, options: { getString: name => ({ cursor, filter })[name] },
      deferReply: async value => replies.push(value), editReply: async value => replies.push(value) };
    await handleActionAudit(interaction, s.storage(), controller.signal, () => true);
    return replies;
  }
  const filtered = await run({ filter: "unknown" });
  assert.equal(filtered[0].flags, 64);
  assert.match(filtered[1].content, /Résultats inconnus/);
  assert.ok(filtered[1].content.includes(s.ids.unknown));
  assert.ok(!filtered[1].content.includes(target));
  assert.doesNotMatch(filtered[1].content, /failed|succeeded|released/);
  assert.deepEqual(filtered[1].allowedMentions, { parse: [] });
  const empty = await run({ filter: "unknown", cursor: "u:" + (now - 2 * DAY) + ":timeout:" + s.ids.unknown });
  assert.match(empty[1].content, /Aucun résultat inconnu sur cette page/);
  const replies = await run();
  assert.equal(replies[0].flags, 64);
  assert.match(replies[1].content, /Curseur suivant/);
  assert.match(replies[1].content, /Aucun ID de cible/);
  assert.ok(replies[1].content.length < 2000);
  assert.ok(!replies[1].content.includes(target));
  assert.deepEqual(replies[1].allowedMentions, { parse: [] });
  for (const options of [{ filter: "invalid" }, { filter: "unknown", transfer: true }, { actor: "11" }, { transfer: true }, { fail: true }, { cursor: "invalid" }]) {
    const denied = await run(options);
    assert.equal(denied[1].content, "Audit indisponible ou refusé.");
  }
  assert.equal((await run({ cancel: true })).length, 1);
});

test("unknown outcomes paginate separately across journals and disappear after reconciliation", t => {
  const s = setup(t);
  const db = new DatabaseSync(join(s.directory, "cdefensor.sqlite"));
  const ids = [], time = now - 2 * DAY;
  try {
    const insert = db.prepare(`
      INSERT INTO quarantine_actions (action_id, guild_id, channel_id, member_id, joined_at, policy_revision,
        planned_allow, planned_deny, applied_by, created_ms, release_by, release_ms, updated_by, updated_ms, status)
      VALUES (?, ?, ?, ?, ?, 1, '0', '2048', ?, ?, ?, ?, ?, ?, ?)
    `);
    for (let i = 0; i < 8; i++) {
      const id = randomUUID(), release = i % 2 === 1;
      const status = i === 6 ? "applied" : release ? "release_unknown" : "apply_unknown";
      insert.run(id, i === 7 ? other : guild, String(300 + i), target, new Date(time - 1000).toISOString(),
        owner, time - 100, release ? owner : null, release ? time : null, owner, time, status);
      if (i < 6) ids.push(id);
    }
  } finally { db.close(); }
  s.restart();
  const storage = s.storage();
  const page = cursor => storage.listActionAudit(guild, cursor, now, "unknown");
  const first = page(null);
  assert.equal(first.entries.length, 5);
  assert.match(first.next_cursor, /^u:/);
  const second = page(first.next_cursor);
  assert.equal(second.next_cursor, null);
  const entries = [...first.entries, ...second.entries];
  assert.deepEqual(entries.map(row => row.action_id), [...ids.sort(), s.ids.unknown]);
  assert.deepEqual(new Set(entries.map(row => row.status)), new Set(["apply_unknown", "release_unknown", "unknown"]));
  assert.throws(() => page(storage.listActionAudit(guild, null, now).next_cursor), /AUDIT_UNAVAILABLE/);
  assert.throws(() => storage.listActionAudit(guild, first.next_cursor, now), /AUDIT_UNAVAILABLE/);
  storage.finishQuarantineAction(guild, ids[0], owner, "reconciled", now);
  assert.deepEqual(page(null).entries.map(row => row.action_id), ids.slice(1));
  assert.deepEqual(page(first.next_cursor).entries, second.entries);
});

test("audit command offers an optional unknown filter with localized labels", () => {
  const definition = JSON.parse(readFileSync(new URL("../../apps/gateway/src/commands/cdefensor-audit.json", import.meta.url)));
  const filter = definition.options.find(option => option.name === "filter");
  assert.equal(filter.type, 3);
  assert.ok(!filter.required);
  assert.equal(filter.choices[0].value, "unknown");
  for (const locale of ["fr", "de"]) assert.ok(filter.choices[0].name_localizations[locale]);
});
