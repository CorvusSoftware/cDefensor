import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

import { validateMemberJoined } from "../../apps/gateway/dist/orchestration/guard.js";

const require = createRequire(import.meta.url);
const guard = require("../../engines/guard/target/release/cdefensor_guard.node");
const event = JSON.parse(readFileSync(new URL("../fixtures/member-joined.v1.json", import.meta.url), "utf8"));

test("native contract preserves IDs above JavaScript safe integer range", () => {
  assert.deepEqual(JSON.parse(validateMemberJoined(guard, event)), event);
  const max = { ...event, member_id: "18446744073709551615" };
  assert.deepEqual(JSON.parse(validateMemberJoined(guard, max)), max);
});

test("native contract rejects invalid events without disclosing their values", () => {
  const invalid = [
    { ...event, schema_version: 2 },
    { ...event, guild_id: 123 },
    { ...event, guild_id: "18446744073709551616" },
    { ...event, member_id: "１２３" },
    { ...event, occurred_at: "2026-02-30T00:00:00Z" },
    { ...event, is_bot: "false" },
    { ...event, unexpected: "private-value" },
    null,
  ];
  for (const candidate of invalid) {
    assert.throws(() => validateMemberJoined(guard, candidate), { message: "INVALID_EVENT" });
  }
  assert.throws(() => validateMemberJoined(guard, undefined), { message: "INVALID_EVENT" });
  assert.throws(() => validateMemberJoined(guard, 1n), { message: "INVALID_EVENT" });
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => validateMemberJoined(guard, cyclic), { message: "INVALID_EVENT" });
});

test("native boundary rejects malformed or oversized input and remains usable", () => {
  assert.throws(() => guard.validateMemberJoined("{"), { message: "INVALID_JSON" });
  assert.throws(() => guard.validateMemberJoined("a".repeat(1025)), { message: "PAYLOAD_TOO_LARGE" });
  assert.throws(() => guard.validateMemberJoined("é".repeat(513)), { message: "PAYLOAD_TOO_LARGE" });
  assert.throws(() => validateMemberJoined(guard, "x".repeat(1025)), { message: "PAYLOAD_TOO_LARGE" });
  assert.deepEqual(JSON.parse(validateMemberJoined(guard, event)), event);
});

test("native boundary rejects ambiguous top-level JSON keys", () => {
  const raw = JSON.stringify(event);
  for (const duplicate of [
    '"schema_version":2,',
    '"guild_id":"42",',
    '"\\u0067uild_id":"42",',
  ]) {
    assert.throws(() => guard.validateMemberJoined("{" + duplicate + raw.slice(1)), { message: "INVALID_EVENT" });
  }
  assert.deepEqual(JSON.parse(validateMemberJoined(guard, event)), event);
});

test("Rust proposes review only on a bounded threshold crossing", () => {
  assert.equal(guard.proposeRaidReview(0, 1, 2), false);
  assert.equal(guard.proposeRaidReview(1, 2, 2), true);
  assert.equal(guard.proposeRaidReview(2, 2, 2), false);
  assert.equal(guard.proposeRaidReview(2, 3, 2), false);
  assert.equal(guard.proposeRaidReview(9999, 10000, 10000), true);
  for (const args of [[-1, 0, 2], [0, 2, 2], [3, 2, 2], [1, 2, 1],
    [1, 2, 10001], [0.5, 1, 2], [NaN, 1, 2], [1, Infinity, 2]]) {
    assert.throws(() => guard.proposeRaidReview(...args), { message: "INVALID_RAID_EVIDENCE" });
  }
});

test("Rust classifies only bounded crossing evidence, not malicious intent", () => {
  for (const [count, window, severity] of [[2, 1, "moderate"], [9, 1, "moderate"],
    [10, 10, "elevated"], [10, 11, "moderate"], [10000, 3600, "elevated"]]) {
    assert.equal(guard.classifyRaidReview(count, count, window), severity);
  }
  for (const args of [[1, 1, 1], [2, 3, 1], [2, 2, 0], [2, 2, 3601],
    [2, 2, 1.5], [2.5, 2.5, 1], [NaN, NaN, 1], [10001, 10001, 1], [2, Infinity, 1]]) {
    assert.throws(() => guard.classifyRaidReview(...args), { message: "INVALID_RAID_EVIDENCE" });
  }
});

test("Rust classifies newly granted role permission bits without numeric precision loss", () => {
  for (const [before, after, severity] of [
    ["0", "8", "critical"], ["8", "0", "other"], ["8", "24", "elevated"],
    ["0", "2048", "other"], ["0", "9223372036854775808", "other"],
    ["9223372036854775808", "9223372036854775816", "critical"],
    ["18446744073709551615", "0", "other"], ["8", "72", "other"],
  ]) assert.equal(guard.classifyRolePermissionChange(before, after), severity);
  for (const bit of [1n, 2n, 4n, 5n, 13n, 28n, 29n, 40n]) {
    assert.equal(guard.classifyRolePermissionChange("0", (1n << bit).toString()), "elevated");
  }
  for (const args of [["0", "0"], ["00", "8"], ["-1", "8"], ["0", "18446744073709551616"],
    ["", "8"], ["0", "+8"], ["0", " 8"], ["0", "8.0"]]) {
    assert.throws(() => guard.classifyRolePermissionChange(...args), { message: "INVALID_PERMISSION_EVIDENCE" });
  }
});

test("grant context compares exact masks in receipt order within one minute", () => {
  const high = "18446744073709551615", prior = "18446744073709551607";
  for (const [mask, delta, expected] of [
    [high, -60000, true], [prior, 60000, true], [high, -60001, false], [prior, 60001, false],
    [prior, -1, false], [high, 1, false], [high, 0, true], [prior, 0, true], ["0", 0, false],
  ]) assert.equal(guard.matchesRoleGrant(mask, prior, high, delta), expected);
  for (const args of [["00", "0", "8", 0], ["8", "8", "8", 0], ["0", "0", high + "0", 1],
    ["0", "0", "8", NaN], ["0", "0", "8", 0.5], ["0", "0", "8", Infinity]]) {
    assert.throws(() => guard.matchesRoleGrant(...args), { message: "INVALID_PERMISSION_EVIDENCE" });
  }
});
