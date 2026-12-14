import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { inspectRoleUpdate, inspectMemberRoleUpdate } from "../../apps/gateway/dist/audit/attribution.js";
import { handleRoleAudit } from "../../apps/gateway/dist/commands/role-audit.js";

const guild = "9007199254740993", other = "9007199254740994", role = "42", owner = "10", bot = "13";
const now = Date.now(), observed = now - 120000, high = "9223372036854775808";
const source = { role_id: role, observed_ms: observed, before_mask: "0", after_mask: high, repeated: false };
const snowflake = (ms, n = 0) => String(((BigInt(ms) - 1420070400000n) << 22n) + BigInt(n));
const entry = (patch = {}) => ({ id: snowflake(observed), action_type: 31, target_id: role, user_id: "11",
  changes: [{ key: "permissions", old_value: "0", new_value: high }], ...patch });
function fixture(entries) {
  const calls = [];
  const rest = { async get(path, { query, signal }) {
    signal.throwIfAborted(); calls.push({ path, query: Object.fromEntries(query) }); return { audit_log_entries: entries };
  } };
  return { calls, run: (value = source, time = now) => inspectRoleUpdate(rest, guild, value, bot, new AbortController().signal, time) };
}

test("role attribution requires exact permission transition and remains order-independent", async () => {
  const f = fixture([entry({ id: snowflake(observed + 20), changes: [{ key: "permissions", old_value: high, new_value: "0" }] }),
    entry({ id: snowflake(observed - 30001), user_id: "99" }), entry()]);
  assert.deepEqual(await f.run(), { status: "matched", actor_id: "11" });
  assert.deepEqual(f.calls, [{ path: "/guilds/" + guild + "/audit-logs",
    query: { action_type: "31", before: snowflake(observed + 30001), limit: "100" } }]);
  assert.deepEqual(await fixture([entry({ user_id: bot })]).run(), { status: "self" });
});

test("incomplete, duplicate, malformed and ambiguous role matches never identify an actor", async () => {
  for (const entries of [[], [entry({ target_id: "44" })], [entry({ changes: [] })],
    [entry({ changes: [{ key: "name", new_value: "redacted" }] })],
    [entry({ changes: [{ key: "permissions", old_value: 0, new_value: high }] })],
    [entry({ changes: [{ key: "permissions", new_value: high }] })],
    [entry(), entry({ id: snowflake(observed, 1) })], [entry(), entry()],
    [entry({ action_type: 28 })], [entry({ user_id: null })],
    Array.from({ length: 100 }, (_, i) => entry({ id: snowflake(observed, i) }))]) {
    assert.deepEqual(await fixture(entries).run(), { status: "uncertain" });
  }
  const f = fixture([entry()]);
  assert.deepEqual(await f.run({ ...source, repeated: true }), { status: "uncertain" });
  assert.deepEqual(await f.run(source, observed + 59999), { status: "too_early" });
  await assert.rejects(f.run(source, observed + 86400000));
  assert.equal(f.calls.length, 0);
});

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-role-audit-"));
  let storage = openStorage(directory);
  t.after(() => { storage.close(); rmSync(directory, { recursive: true, force: true }); });
  for (const id of [guild, other]) storage.registerGuild(id);
  storage.setMemberPolicy(guild, 1, "observe", 2, 60);
  return { directory, storage: () => storage, restart() { storage.close(); storage = openStorage(directory); } };
}

test("role observation journal is revision-bound, bounded, scoped and retained across restart", t => {
  const s = setup(t), storage = s.storage();
  assert.equal(storage.recordRolePermissionChange(other, role, "0", high, () => "other", observed), false);
  assert.equal(storage.recordRolePermissionChange(guild, role, high, high, () => "other", observed), false);
  assert.equal(storage.recordRolePermissionChange(guild, role, "0", high, () => "other", observed), true);
  assert.equal(storage.recordRolePermissionChange(guild, role, "0", high, () => "other", observed), false);
  const first = storage.listRoleObservations(guild, role, now)[0];
  assert.equal(first.policy_revision, 2);
  assert.equal(first.after_mask, high);
  assert.throws(() => storage.getRoleObservation(other, first.observation_id, now));
  storage.setMemberPolicy(guild, 2, "observe", 3, 60);
  storage.recordRolePermissionChange(guild, role, "0", high, () => "other", observed + 1);
  assert.equal(storage.getRoleObservation(guild, first.observation_id, now).repeated, true);
  for (let i = 0; i < 126; i++) assert.equal(storage.recordRolePermissionChange(guild, String(100 + i), "0", high, () => "other", observed), true);
  assert.equal(storage.recordRolePermissionChange(guild, "999", "0", high, () => "other", observed), false);
  s.restart();
  assert.deepEqual(s.storage().listRoleObservations(guild, role, now).map(x => x.policy_revision), [3, 2]);
  assert.throws(() => s.storage().recordRolePermissionChange(guild, role, "0", "18446744073709551616", () => "other", now));
  s.storage().purgeRoleObservations(now + 86400000);
  assert.deepEqual(s.storage().listRoleObservations(guild, role, now + 86400000), []);
});

test("owner role command lists and inspects privately without retaining actor", async t => {
  const s = setup(t);
  s.storage().recordRolePermissionChange(guild, role, "0", high, () => "other", observed);
  const id = s.storage().listRoleObservations(guild, role, now)[0].observation_id;
  async function run(operation, value, actor = owner, transfer = false, change = false) {
    const replies = [];
    let reads = 0, audits = 0;
    const interaction = { guildId: guild, inGuild: () => true, user: { id: actor }, locale: "fr",
      client: { user: { id: bot }, rest: { async get(path, { signal }) {
        signal.throwIfAborted();
        if (path === "/guilds/" + guild) return { id: guild, owner_id: ++reads >= 2 && transfer ? "99" : owner };
        assert.equal(path, "/guilds/" + guild + "/audit-logs");
        audits++;
        if (change) s.storage().recordRolePermissionChange(guild, role, "0", high, () => "other", observed + 1);
        return { audit_log_entries: [entry()] };
      } } }, options: { getString: name => ({ operation, id: value })[name] },
      deferReply: async value => replies.push(value), editReply: async value => replies.push(value) };
    await handleRoleAudit(interaction, s.storage(), new AbortController().signal, () => true);
    assert.equal(replies[0].flags, 64);
    assert.deepEqual(replies[1].allowedMentions, { parse: [] });
    return { content: replies[1].content, audits };
  }
  assert.match((await run("list", role)).content, new RegExp(id));
  assert.match((await run("inspect", id)).content, /ID acteur: 11/);
  assert.deepEqual(await run("inspect", id, "12"), { content: "Audit des rôles indisponible ou refusé.", audits: 0 });
  assert.match((await run("inspect", id, owner, true)).content, /refusé/);
  assert.match((await run("inspect", id, owner, false, true)).content, /refusé/);
  assert.deepEqual(await run("inspect", id), { content: "Attribution incertaine.\nChangements de permissions observés uniquement ; journal incomplet, aucune preuve d’attaque ni autorisation de sanction.", audits: 0 });
  assert.ok(!JSON.stringify(s.storage().getRoleObservation(guild, id, now)).includes("actor_id"));
});

const memberId = "18446744073709551615", joined = observed - 1000;
const memberSource = { member_id: memberId, role_id: role, joined_ms: joined, observed_ms: observed, direction: "add", repeated: false };
function memberEntry(patch = {}) {
  return entry({ action_type: 25, target_id: memberId, changes: [{ key: "$add", new_value: [{ id: role, name: "not retained" }] }], ...patch });
}
function memberLookup(entries, value = memberSource, time = now) {
  return inspectMemberRoleUpdate({ async get(path, { query, signal }) {
    signal.throwIfAborted();
    assert.equal(path, "/guilds/" + guild + "/audit-logs");
    assert.equal(query.get("action_type"), "25");
    return { audit_log_entries: entries };
  } }, guild, value, bot, new AbortController().signal, time);
}

test("member-role audit matches exact direction, member and role; ignores own actor", async () => {
  const remove = memberEntry({ id: snowflake(observed, 1), changes: [{ key: "$remove", new_value: [{ id: role }] }] });
  assert.deepEqual(await memberLookup([remove, memberEntry()]), { status: "matched", actor_id: "11" });
  assert.deepEqual(await memberLookup([remove], { ...memberSource, direction: "remove" }), { status: "matched", actor_id: "11" });
  assert.deepEqual(await memberLookup([memberEntry({ user_id: bot })]), { status: "self" });
  assert.deepEqual(await memberLookup([memberEntry({ target_id: "45" })]), { status: "uncertain" });
  assert.deepEqual(await memberLookup([memberEntry({ changes: [{ key: "$add", new_value: [{ id: "99" }] }] })]), { status: "uncertain" });
});

test("member-role audit rejects multiple roles, duplicate matches, integration and earlier membership", async () => {
  for (const entries of [[memberEntry(), memberEntry({ id: snowflake(observed, 1) })],
    [memberEntry({ changes: [{ key: "$add", new_value: [{ id: role }, { id: "99" }] }] })],
    [memberEntry({ changes: [{ key: "$add", old_value: [], new_value: [{ id: role }] }] })],
    [memberEntry({ options: { integration_type: "0" } })],
    [memberEntry({ user_id: null })], [memberEntry({ id: snowflake(joined - 1) })]]) {
    assert.deepEqual(await memberLookup(entries), { status: "uncertain" });
  }
  assert.deepEqual(await memberLookup([memberEntry()], { ...memberSource, repeated: true }), { status: "uncertain" });
  assert.deepEqual(await memberLookup([memberEntry()], memberSource, observed + 59999), { status: "too_early" });
  await assert.rejects(memberLookup([memberEntry()], { ...memberSource, joined_ms: observed + 1 }));
});

test("member-role journal preserves exact single-role observations, tenant and retention", t => {
  const s = setup(t), storage = s.storage();
  assert.equal(storage.recordMemberRoleChange(other, memberId, role, joined, "add", observed), false);
  assert.equal(storage.recordMemberRoleChange(guild, memberId, role, joined, "add", observed), true);
  assert.equal(storage.recordMemberRoleChange(guild, memberId, role, joined, "add", observed), false);
  const first = storage.listMemberRoleObservations(guild, memberId, now)[0];
  assert.equal(first.joined_ms, joined);
  assert.equal(first.policy_revision, 2);
  assert.throws(() => storage.getMemberRoleObservation(other, first.observation_id, now));
  storage.recordMemberRoleChange(guild, memberId, role, joined, "remove", observed + 1);
  assert.equal(storage.getMemberRoleObservation(guild, first.observation_id, now).repeated, false);
  storage.recordMemberRoleChange(guild, memberId, role, joined, "add", observed + 2);
  assert.equal(storage.getMemberRoleObservation(guild, first.observation_id, now).repeated, true);
  for (let i = 0; i < 125; i++) assert.equal(storage.recordMemberRoleChange(guild, String(100 + i), role, joined, "add", observed), true);
  assert.equal(storage.recordMemberRoleChange(guild, "999", role, joined, "add", observed), false);
  assert.throws(() => storage.recordMemberRoleChange(guild, memberId, guild, joined, "add", observed));
  s.restart();
  assert.equal(s.storage().listMemberRoleObservations(guild, memberId, now).length, 3);
  s.storage().purgeRoleObservations(now + 86400000);
  assert.deepEqual(s.storage().listMemberRoleObservations(guild, memberId, now + 86400000), []);
});

test("owner can list and inspect member-role evidence without persisting actor or name", async t => {
  const s = setup(t);
  s.storage().recordMemberRoleChange(guild, memberId, role, joined, "add", observed,
    { mask: "8", classify: () => "critical" });
  const id = s.storage().listMemberRoleObservations(guild, memberId, now)[0].observation_id;
  async function run(operation, value, actor = owner, transfer = false) {
    const replies = [];
    let reads = 0, audits = 0;
    const interaction = { guildId: guild, inGuild: () => true, user: { id: actor }, locale: "fr",
      client: { user: { id: bot }, rest: { async get(path, { signal }) {
        signal.throwIfAborted();
        if (path === "/guilds/" + guild) return { id: guild, owner_id: ++reads >= 2 && transfer ? "99" : owner };
        assert.equal(path, "/guilds/" + guild + "/audit-logs");
        audits++; return { audit_log_entries: [memberEntry()] };
      } } }, options: { getString: name => ({ operation, id: value })[name] },
      deferReply: async value => replies.push(value), editReply: async value => replies.push(value) };
    await handleRoleAudit(interaction, s.storage(), new AbortController().signal, () => true);
    assert.equal(replies[0].flags, 64);
    assert.deepEqual(replies[1].allowedMentions, { parse: [] });
    return { content: replies[1].content, audits };
  }
  const list = (await run("list-member", memberId)).content;
  assert.match(list, /Rôle ajouté/);
  assert.match(list, /Signal critique \| 8/);
  assert.match(list, /pas les droits effectifs/);
  assert.match((await run("list-member", memberId, owner, true)).content, /refusé/);
  assert.match((await run("inspect-member", id)).content, /ID acteur: 11/);
  assert.equal((await run("inspect-member", id, "12")).audits, 0);
  assert.match((await run("inspect-member", id, owner, true)).content, /refusé/);
  assert.ok(!JSON.stringify(s.storage().getMemberRoleObservation(guild, id, now)).includes("not retained"));
});

test("priority role queue is scoped, ordered, paginated and retains historical classifications", t => {
  const s = setup(t), storage = s.storage();
  const write = (r, severity, at) => storage.recordRolePermissionChange(guild, r, "0", "8", () => severity, at);
  for (let i = 0; i < 6; i++) write(String(200 + i), "critical", observed);
  write("300", "elevated", observed + 1);
  write("301", "other", observed + 2);
  assert.throws(() => write("302", "unclassified", observed), { message: "INVALID_GUARD_RESPONSE" });
  assert.throws(() => write("303", "bad", observed), { message: "INVALID_GUARD_RESPONSE" });
  const first = storage.listPriorityRoleObservations(guild, null, now);
  assert.equal(first.entries.length, 5);
  assert.ok(first.entries.every(row => row.severity === "critical"));
  const second = storage.listPriorityRoleObservations(guild, first.next_cursor, now);
  assert.deepEqual(second.entries.map(row => row.severity), ["critical", "elevated"]);
  assert.equal(new Set([...first.entries, ...second.entries].map(row => row.observation_id)).size, 7);
  assert.equal(second.next_cursor, null);
  assert.deepEqual(storage.listPriorityRoleObservations(other, first.next_cursor, now).entries, []);
  assert.throws(() => storage.listPriorityRoleObservations(guild, "bad", now));
  storage.setMemberPolicy(guild, 2, "disabled", 2, 60);
  s.restart();
  assert.deepEqual(s.storage().listPriorityRoleObservations(guild, null, now), first);
  assert.deepEqual(s.storage().listPriorityRoleObservations(guild, null, now + 86400000).entries, []);
});

test("legacy unclassified evidence remains readable and excluded from sensitive priority queue", t => {
  const s = setup(t);
  const db = new DatabaseSync(join(s.directory, "cdefensor.sqlite"));
  try {
    db.prepare(`INSERT INTO role_permission_observations
      (observation_id, guild_id, role_id, observed_ms, policy_revision, before_mask, after_mask)
      VALUES ('00000000-0000-4000-8000-000000000001', ?, ?, ?, 2, '0', '8')`).run(guild, role, observed);
  } finally { db.close(); }
  assert.equal(s.storage().listRoleObservations(guild, role, now)[0].severity, "unclassified");
  assert.deepEqual(s.storage().listPriorityRoleObservations(guild, null, now).entries, []);
});

test("owner priority command is private, pages, and suppresses disclosure on ownership transfer", async t => {
  const s = setup(t);
  for (let i = 0; i < 6; i++) s.storage().recordRolePermissionChange(guild, String(400 + i), "0", "8", () => "critical", observed);
  async function run(cursor = null, actor = owner, transfer = false) {
    const replies = [];
    let reads = 0;
    const interaction = { guildId: guild, inGuild: () => true, user: { id: actor }, locale: "fr",
      client: { user: { id: bot }, rest: { async get(path, { signal }) {
        signal.throwIfAborted(); assert.equal(path, "/guilds/" + guild);
        return { id: guild, owner_id: ++reads >= 2 && transfer ? "99" : owner };
      } } }, options: { getString: name => ({ operation: "priority", id: null, cursor })[name] },
      deferReply: async value => replies.push(value), editReply: async value => replies.push(value) };
    await handleRoleAudit(interaction, s.storage(), new AbortController().signal, () => true);
    assert.equal(replies[0].flags, 64);
    return replies[1].content;
  }
  const first = await run();
  assert.match(first, /Signal critique/);
  const cursor = first.match(/Curseur suivant: ([^\n]+)/)?.[1];
  assert.ok(cursor);
  const second = await run(cursor);
  assert.match(second, /Signal critique/);
  assert.doesNotMatch(second, /Curseur suivant/);
  assert.match(await run(null, "12"), /refusé/);
  assert.match(await run(null, owner, true), /refusé/);
  assert.match(await run("bad"), /refusé/);
});

test("member role grant triage retains cached evidence, rejects invalid classifications and does not reclassify", t => {
  const s = setup(t), storage = s.storage();
  const classify = (before, after) => {
    assert.equal(before, "0");
    assert.equal(after, "8");
    return "critical";
  };
  assert.equal(storage.recordMemberRoleChange(other, memberId, role, joined, "add", observed,
    { mask: "8", classify: () => assert.fail("disabled policy") }), false);
  assert.equal(storage.recordMemberRoleChange(guild, memberId, role, joined, "add", observed,
    { mask: "8", classify }), true);
  assert.equal(storage.recordMemberRoleChange(guild, memberId, role, joined, "add", observed,
    { mask: "1", classify: () => "other" }), false);
  storage.recordMemberRoleChange(guild, memberId, role, joined, "remove", observed + 1);
  storage.recordMemberRoleChange(guild, memberId, "43", joined, "add", observed + 2,
    { mask: "0", classify: () => assert.fail("zero mask") });
  storage.recordMemberRoleChange(guild, memberId, "44", joined, "add", observed + 3);
  assert.throws(() => storage.recordMemberRoleChange(guild, memberId, role, joined, "add", observed + 4,
    { mask: high, classify: () => "unclassified" }), { message: "INVALID_GUARD_RESPONSE" });
  assert.throws(() => storage.recordMemberRoleChange(guild, memberId, role, joined, "remove", observed + 4,
    { mask: "8", classify }));
  assert.throws(() => storage.recordMemberRoleChange(guild, memberId, role, joined, "add", observed + 4,
    { mask: "18446744073709551616", classify }));
  storage.setMemberPolicy(guild, 2, "disabled", 2, 60);
  s.restart();
  assert.deepEqual(s.storage().listMemberRoleObservations(guild, memberId, now).map(x => [x.role_mask, x.severity]),
    [[null, "unclassified"], ["0", "other"], [null, "unclassified"], ["8", "critical"]]);
  assert.deepEqual(s.storage().listMemberRoleObservations(other, memberId, now), []);
  assert.deepEqual(s.storage().listMemberRoleObservations(guild, memberId, now + 86400000), []);
});

test("purging a nearby repeat cannot restore attribution for either role journal", async t => {
  const storage = setup(t).storage();
  const earlier = observed - 20000;
  for (const time of [earlier, observed]) {
    storage.recordRolePermissionChange(guild, role, "0", high, () => "other", time);
    storage.recordMemberRoleChange(guild, memberId, role, earlier - 1000, "add", time);
  }
  const id = storage.listRoleObservations(guild, role, now)[0].observation_id;
  const mid = storage.listMemberRoleObservations(guild, memberId, now)[0].observation_id;
  assert.equal(storage.getRoleObservation(guild, id, now).repeated, true);
  assert.equal(storage.getMemberRoleObservation(guild, mid, now).repeated, true);
  const later = earlier + 86400000;
  storage.purgeRoleObservations(later);
  const f = fixture([entry()]);
  assert.deepEqual(await f.run(storage.getRoleObservation(guild, id, later), later), { status: "uncertain" });
  assert.deepEqual(await memberLookup([memberEntry()], storage.getMemberRoleObservation(guild, mid, later), later),
    { status: "uncertain" });
  assert.equal(f.calls.length, 0);
  const boundary = observed + 86400000 - 60000;
  assert.equal((await f.run(source, boundary - 1)).status, "matched");
  assert.equal((await f.run(source, boundary)).status, "uncertain");
});

test("full audit pages must descend past the inclusive lower bound", async () => {
  const page = [entry(), ...Array.from({ length: 98 }, (_, i) =>
    entry({ id: snowflake(observed - i - 1), target_id: "99" }))];
  const older = entry({ id: snowflake(observed - 30001) });
  const edge = entry({ id: snowflake(observed - 30000), target_id: "99" });
  assert.deepEqual(await fixture([...page, older]).run(), { status: "matched", actor_id: "11" });
  for (const rows of [[...page, edge], [...page, edge, older], [older, ...page],
    [...page.slice(0, 98), entry({ id: snowflake(observed - 30000) }), older]]) {
    assert.deepEqual(await fixture(rows).run(), { status: "uncertain" });
  }
});

test("both role journals reclaim expired slots without evicting live evidence", t => {
  const storage = setup(t).storage();
  const add = (id, time) => [
    storage.recordRolePermissionChange(guild, id, "0", "8", () => "critical", time),
    storage.recordMemberRoleChange(guild, id, role, observed, "add", time),
  ];
  for (let i = 0; i < 128; i++) assert.deepEqual(add(String(100 + i), now + i), [true, true]);
  const later = now + 86400000;
  assert.deepEqual(add("500", later - 1), [false, false]);
  assert.deepEqual(add("500", later), [true, true]);
  assert.deepEqual(add("500", later), [false, false]);
  assert.deepEqual(add("501", later), [false, false]);
  assert.equal(storage.listRoleObservations(guild, "101", later).length, 1);
  assert.equal(storage.listMemberRoleObservations(guild, "101", later).length, 1);
});

test("member priority pages retain sensitive grants in severity, time and UUID order", t => {
  const s = setup(t), storage = s.storage();
  const add = (id, mask, severity, time = observed) => storage.recordMemberRoleChange(
    guild, id, role, joined, "add", time, { mask, classify: () => severity });
  for (let i = 0; i < 6; i++) add(String(200 + i), "8", "critical");
  add("300", "2", "elevated", observed + 2);
  add("301", "8", "critical", observed + 1);
  add("302", "1", "other");
  add("303", "8", "critical", now + 1);
  storage.recordMemberRoleChange(guild, "304", role, joined, "remove", observed);
  storage.recordMemberRoleChange(guild, "305", role, joined, "add", observed);
  assert.deepEqual(storage.listPriorityRoleObservations(guild, null, now).entries, []);
  const first = storage.listPriorityMemberRoleObservations(guild, null, now);
  assert.equal(first.entries.length, 5);
  assert.ok(first.next_cursor && first.next_cursor.length <= 64);
  const second = storage.listPriorityMemberRoleObservations(guild, first.next_cursor, now);
  assert.equal(second.next_cursor, null);
  const rows = [...first.entries, ...second.entries];
  assert.equal(rows[0].member_id, "301");
  assert.equal(rows[7].member_id, "300");
  assert.deepEqual(rows.slice(0, 7).map(row => row.role_mask), Array(7).fill("8"));
  const tied = rows.slice(1, 7).map(row => row.observation_id);
  assert.deepEqual(tied, [...new Set(tied)].sort().reverse());
  assert.deepEqual(storage.listPriorityMemberRoleObservations(other, first.next_cursor, now).entries, []);
  assert.throws(() => storage.listPriorityRoleObservations(guild, first.next_cursor, now));
  storage.setMemberPolicy(guild, 2, "disabled", 2, 60);
  s.restart();
  assert.deepEqual(s.storage().listPriorityMemberRoleObservations(guild, null, now), first);
  const later = s.storage().listPriorityMemberRoleObservations(guild, null, observed + 86400000);
  assert.deepEqual(later.entries.map(row => row.member_id), ["303", "301", "300"]);
});

test("member priority is private and suppresses disclosure on invalid options or ownership transfer", async t => {
  const storage = setup(t).storage();
  for (let i = 0; i < 6; i++) storage.recordMemberRoleChange(guild, memberId, String(400 + i), joined,
    "add", observed + i, { mask: "8", classify: () => "critical" });
  async function run({ cursor = null, id = null, actor = owner, transfer = false, locale = "fr" } = {}) {
    const replies = [];
    let reads = 0;
    const interaction = { guildId: guild, inGuild: () => true, user: { id: actor }, locale,
      client: { user: { id: bot }, rest: { async get(path) {
        assert.equal(path, "/guilds/" + guild);
        return { id: guild, owner_id: ++reads === 2 && transfer ? "99" : owner };
      } } }, options: { getString: name => ({ operation: "priority-member", id, cursor })[name] },
      deferReply: async value => replies.push(value), editReply: async value => replies.push(value) };
    await handleRoleAudit(interaction, storage, new AbortController().signal, () => true);
    assert.equal(replies[0].flags, 64);
    assert.deepEqual(replies[1].allowedMentions, { parse: [] });
    assert.ok(replies[1].content.length <= 2000);
    return replies[1].content;
  }
  const first = await run();
  assert.match(first, /Signal critique/);
  assert.match(first, /permissions en cache/);
  assert.ok(first.includes("Membre " + memberId + " | Rôle 405 | Signal critique"));
  const cursor = first.match(/Curseur suivant: (\S+)/)?.[1];
  assert.ok(cursor);
  const last = await run({ cursor });
  assert.ok(last.includes("Membre " + memberId + " | Rôle 400 | Signal critique"));
  assert.doesNotMatch(last, /Curseur suivant/);
  for (const options of [{ actor: "11" }, { transfer: true }, { id: memberId }, { cursor: "bad" },
    { cursor: "0|" + observed + "|00000000-0000-4000-8000-000000000001" }]) {
    const denied = await run(options);
    assert.match(denied, /refusé/);
    assert.ok(!denied.includes(memberId));
  }
  assert.match(await run({ locale: "en" }), /Critical signal/);
  assert.match(await run({ locale: "de" }), /Kritisches Signal/);
});

test("role audit command advertises member priority with an optional cursor and no required ID", () => {
  const definition = JSON.parse(readFileSync(new URL("../../apps/gateway/src/commands/cdefensor-role-audit.json", import.meta.url), "utf8"));
  const option = name => definition.options.find(item => item.name === name);
  const choice = option("operation").choices.find(item => item.value === "priority-member");
  assert.ok(choice?.name_localizations.fr && choice.name_localizations.de);
  assert.equal(option("id").required, false);
  assert.equal(option("cursor").max_length, 64);
});

test("grant context scopes sensitive changes to the retained guild, role and policy revision", t => {
  const storage = setup(t).storage();
  storage.setMemberPolicy(other, 1, "observe", 2, 60);
  const write = (g, r, offset, severity = "critical") =>
    storage.recordRolePermissionChange(g, r, "0", "8", () => severity, observed + offset);
  storage.recordMemberRoleChange(guild, memberId, role, joined, "add", observed,
    { mask: "8", classify: () => "critical" });
  const id = storage.listMemberRoleObservations(guild, memberId, now)[0].observation_id;
  write(guild, role, -3);
  write(guild, role, -1);
  write(other, role, -2);
  write(guild, "43", -2);
  write(guild, role, -2, "other");
  write(guild, role, now - observed + 1);
  storage.setMemberPolicy(guild, 2, "observe", 3, 60);
  write(guild, role, 0);
  assert.throws(() => storage.getRoleGrantContext(other, id, now));
  const read = time => storage.getRoleGrantContext(guild, id, time).changes.map(row => row.observed_ms - observed);
  assert.deepEqual(read(now), [-1, -3]);
  assert.deepEqual(read(observed + 86400000 - 3), [-1, now - observed + 1]);
  assert.throws(() => read(observed + 86400000));
  for (const direction of ["remove", "add"]) {
    storage.recordMemberRoleChange(guild, memberId, role, joined, direction, observed + 10);
    const row = storage.listMemberRoleObservations(guild, memberId, now).find(x => x.direction === direction && x.role_mask === null);
    assert.equal(storage.getRoleGrantContext(guild, row.observation_id, now), null);
  }
});

function arrival(storage, { server = guild, member = memberId, time = joined, bot = true, threshold = false } = {}) {
  storage.recordMemberObservation({ schema_version: 1, kind: "member_joined", event_id: randomUUID(),
    guild_id: server, member_id: member, occurred_at: new Date(time).toISOString(), is_bot: bot },
    { proposeRaidReview: () => threshold, classifyRaidReview: () => "moderate" }, observed);
}

test("sensitive grants link only the exact retained bot membership and revision", t => {
  const storage = setup(t).storage();
  storage.setMemberPolicy(other, 1, "observe", 2, 60);
  function grant(member, severity = "critical", roleId = role) {
    storage.recordMemberRoleChange(guild, member, roleId, joined, "add", observed,
      { mask: "8", classify: () => severity });
    const id = storage.listMemberRoleObservations(guild, member, now).find(row => row.role_id === roleId).observation_id;
    return (at = now) => storage.getRoleGrantContext(guild, id, at).bot_incident_id;
  }
  const link = grant(memberId, "elevated");
  arrival(storage, { server: other });
  arrival(storage, { time: joined - 1 });
  arrival(storage, { member: "25", bot: false, threshold: true });
  assert.equal(grant("25")(), null);
  assert.equal(link(), null);
  arrival(storage, { threshold: true });
  assert.ok(storage.listIncidentReviews(guild, now).some(row =>
    row.incident_id === link() && row.reason_code === "RAID_THRESHOLD_EXCEEDED"));
  assert.equal(storage.getIncidentSource(guild, link(), now).member_id, memberId);
  assert.equal(link(joined + 86400000), null);
  assert.equal(grant(memberId, "other", "43")(), null);
  storage.setMemberPolicy(guild, 2, "observe", 3, 60);
  assert.equal(grant(memberId, "critical", "44")(), null);
  assert.ok(link());
});

test("context-member returns five closest matches privately and denies stale ownership or invalid evidence", async t => {
  const storage = setup(t).storage();
  const definition = JSON.parse(readFileSync(new URL("../../apps/gateway/src/commands/cdefensor-role-audit.json", import.meta.url), "utf8"));
  assert.ok(definition.options[0].choices.some(choice => choice.value === "context-member"));
  storage.recordMemberRoleChange(guild, memberId, role, joined, "add", observed,
    { mask: "8", classify: () => "critical" });
  const id = storage.listMemberRoleObservations(guild, memberId, now)[0].observation_id;
  for (let i = 1; i <= 7; i++) storage.recordRolePermissionChange(guild, role, "0", "8", () => "critical", observed - i);
  async function run({ transfer = false, actor = owner, match = true, cursor = null, locale = "fr" } = {}) {
    const replies = [], requests = [];
    const interaction = { guildId: guild, inGuild: () => true, user: { id: actor }, locale,
      client: { user: { id: bot }, rest: { async get(path) {
        requests.push(path);
        return { id: guild, owner_id: transfer && requests.length === 2 ? "99" : owner };
      } } }, options: { getString: name => ({ operation: "context-member", id, cursor })[name] },
      deferReply: async value => replies.push(value), editReply: async value => replies.push(value) };
    await handleRoleAudit(interaction, storage, new AbortController().signal, () => true, { matchesRoleGrant: () => match });
    assert.ok(requests.every(path => path === "/guilds/" + guild));
    assert.equal(replies[0].flags, 64);
    assert.deepEqual(replies[1].allowedMentions, { parse: [] });
    assert.ok(replies[1].content.length <= 2000);
    return replies[1].content;
  }
  arrival(storage);
  const incident = storage.listIncidentReviews(guild, now)[0].incident_id;
  const content = await run();
  assert.ok(content.includes("Incident lié à l’arrivée du bot | " + incident));
  assert.ok((await run({ match: false, locale: "en" })).includes("Bot arrival incident | " + incident));
  assert.deepEqual(content.match(/-\d+ ms/g), ["-1 ms", "-2 ms", "-3 ms", "-4 ms", "-5 ms"]);
  assert.match(content, /cinq correspondances/);
  assert.ok(!content.includes(memberId));
  assert.match(await run({ match: false }), /Aucun changement/);
  assert.match(await run({ locale: "de" }), /fünf/);
  for (const options of [{ transfer: true }, { actor: "11" }, { cursor: "bad" }, { match: "true" }]) {
    const reply = await run(options);
    assert.match(reply, /refusé/);
    assert.ok(!reply.includes(incident));
    assert.doesNotMatch(reply, /Signal critique/);
  }
});
