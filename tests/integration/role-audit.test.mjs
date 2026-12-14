import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { inspectRoleUpdate } from "../../apps/gateway/dist/audit/attribution.js";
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
  return { storage: () => storage, restart() { storage.close(); storage = openStorage(directory); } };
}

test("role observation journal is revision-bound, bounded, scoped and retained across restart", t => {
  const s = setup(t), storage = s.storage();
  assert.equal(storage.recordRolePermissionChange(other, role, "0", high, observed), false);
  assert.equal(storage.recordRolePermissionChange(guild, role, high, high, observed), false);
  assert.equal(storage.recordRolePermissionChange(guild, role, "0", high, observed), true);
  assert.equal(storage.recordRolePermissionChange(guild, role, "0", high, observed), false);
  const first = storage.listRoleObservations(guild, role, now)[0];
  assert.equal(first.policy_revision, 2);
  assert.equal(first.after_mask, high);
  assert.throws(() => storage.getRoleObservation(other, first.observation_id, now));
  storage.setMemberPolicy(guild, 2, "observe", 3, 60);
  storage.recordRolePermissionChange(guild, role, "0", high, observed + 1);
  assert.equal(storage.getRoleObservation(guild, first.observation_id, now).repeated, true);
  for (let i = 0; i < 126; i++) assert.equal(storage.recordRolePermissionChange(guild, String(100 + i), "0", high, observed), true);
  assert.equal(storage.recordRolePermissionChange(guild, "999", "0", high, observed), false);
  s.restart();
  assert.deepEqual(s.storage().listRoleObservations(guild, role, now).map(x => x.policy_revision), [3, 2]);
  assert.throws(() => s.storage().recordRolePermissionChange(guild, role, "0", "18446744073709551616", now));
  s.storage().purgeRoleObservations(now + 86400000);
  assert.deepEqual(s.storage().listRoleObservations(guild, role, now + 86400000), []);
});

test("owner role command lists and inspects privately without retaining actor", async t => {
  const s = setup(t);
  s.storage().recordRolePermissionChange(guild, role, "0", high, observed);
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
        if (change) s.storage().recordRolePermissionChange(guild, role, "0", high, observed + 1);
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
