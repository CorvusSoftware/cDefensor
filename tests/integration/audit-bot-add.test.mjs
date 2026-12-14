import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectBotAddition } from "../../apps/gateway/dist/audit/attribution.js";

const guild = "9007199254740993", member = "18446744073709551615", bot = "13";
const now = Date.now(), joined = now - 120000;
const source = { member_id: member, occurred_at: new Date(joined).toISOString(), is_bot: true };
const snowflake = (ms, n = 0) => String(((BigInt(ms) - 1420070400000n) << 22n) + BigInt(n));
const entry = (patch = {}) => ({ id: snowflake(joined), action_type: 28, target_id: member, user_id: "11", ...patch });

function fixture(entries, patch = {}) {
  const calls = [];
  const rest = { async get(path, { query, signal }) {
    signal.throwIfAborted();
    calls.push({ path, query: Object.fromEntries(query) });
    return { audit_log_entries: entries, ...patch };
  } };
  return { calls, run: (value = source, time = now, signal = new AbortController().signal) =>
    inspectBotAddition(rest, guild, value, bot, signal, time) };
}

test("single matching bot addition is scoped to guild, target and bounded window", async () => {
  const f = fixture([entry({ id: snowflake(joined + 10), target_id: "42" }),
    entry(), entry({ id: snowflake(joined - 30001), user_id: "12" })]);
  assert.deepEqual(await f.run(), { status: "matched", actor_id: "11" });
  assert.deepEqual(f.calls, [{ path: "/guilds/" + guild + "/audit-logs",
    query: { action_type: "28", before: snowflake(joined + 30001), limit: "100" } }]);
});

test("zero, conflicting, malformed or truncated matches never identify an actor", async () => {
  for (const entries of [[], [entry({ target_id: "42" })],
    [entry(), entry({ id: snowflake(joined, 1), user_id: "12" })],
    [entry(), entry()], [entry({ user_id: null })], [entry({ target_id: null })],
    [entry({ action_type: 25 })], [entry({ id: "invalid" })],
    [entry({ id: snowflake(joined + 30001) })],
    Array.from({ length: 100 }, (_, i) => entry({ id: snowflake(joined, i) }))]) {
    assert.deepEqual(await fixture(entries).run(), { status: "uncertain" });
  }
  assert.deepEqual(await fixture([], { audit_log_entries: null }).run(), { status: "uncertain" });
});

test("own action is ignored; non-bot and incomplete time window do not query Discord", async () => {
  assert.deepEqual(await fixture([entry({ user_id: bot })]).run(), { status: "self" });
  const f = fixture([entry()]);
  assert.deepEqual(await f.run({ ...source, is_bot: false }), { status: "not_applicable" });
  assert.deepEqual(await f.run(source, joined + 59999), { status: "too_early" });
  assert.equal(f.calls.length, 0);
});

test("expired, invalid and cancelled context cannot trigger audit lookup", async () => {
  const f = fixture([entry()]);
  await assert.rejects(f.run(source, joined + 86400000), { message: "INVALID_AUDIT_CONTEXT" });
  await assert.rejects(f.run({ ...source, member_id: "0" }), { message: "INVALID_AUDIT_CONTEXT" });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(f.run(source, now, controller.signal));
  assert.equal(f.calls.length, 0);
  await assert.rejects(inspectBotAddition({ get: async () => { throw new Error("synthetic API error"); } },
    guild, source, bot, new AbortController().signal, now));
});

test("a full bot audit page must cover the entire window in one request", async () => {
  const page = [entry(), ...Array.from({ length: 98 }, (_, i) =>
    entry({ id: snowflake(joined - i - 1), target_id: "42" }))];
  for (const [age, status] of [[30000, "uncertain"], [30001, "matched"]]) {
    const f = fixture([...page, entry({ id: snowflake(joined - age), target_id: "42" })]);
    assert.equal((await f.run()).status, status);
    assert.equal(f.calls.length, 1);
  }
});
