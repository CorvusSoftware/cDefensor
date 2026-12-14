import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, platform, release, arch } from "node:os";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { validateMemberJoined } from "../../apps/gateway/dist/orchestration/guard.js";
import { validateRoleSnapshot } from "../../apps/gateway/dist/orchestration/recovery.js";

const require = createRequire(import.meta.url);
const guard = require("../../engines/guard/target/release/cdefensor_guard.node");
const recovery = fileURLToPath(new URL("../../tools/recovery/dist/recovery", import.meta.url));
const fixture = (name) => JSON.parse(readFileSync(new URL("../fixtures/" + name, import.meta.url), "utf8"));
const event = fixture("member-joined.v1.json");
const { snapshot } = fixture("member-policy-incident-snapshot.v1.json");
const fullSnapshot = {
  ...snapshot,
  roles: [
    snapshot.roles[0],
    ...Array.from({ length: 249 }, (_, i) => ({
      ...snapshot.roles[1],
      role_id: String(9007199254740994n + BigInt(i)),
      position: i + 1,
    })),
  ],
};

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (q) => sorted[Math.ceil(sorted.length * q) - 1];
  return { samples: sorted.length, p50_ms: percentile(0.5), p95_ms: percentile(0.95),
    p99_ms: percentile(0.99), max_ms: sorted.at(-1) };
}

function native() {
  const output = JSON.parse(validateMemberJoined(guard, event));
  assert.equal(output.member_id, event.member_id);
}

async function go(input) {
  const output = await validateRoleSnapshot(recovery, input.guild_id, input);
  assert.equal(output.role_count, input.roles.length);
}

const coldStart = performance.now();
native();
const coldMs = performance.now() - coldStart;
for (let i = 0; i < 1000; i++) native();
const nativeSamples = [];
for (let i = 0; i < 10000; i++) {
  const start = performance.now();
  native();
  nativeSamples.push(performance.now() - start);
}

async function measureGo(input) {
  const samples = [];
  for (let i = 0; i < 3; i++) await go(input);
  for (let i = 0; i < 50; i++) {
    const start = performance.now();
    await go(input);
    samples.push(performance.now() - start);
  }
  return { roles: input.roles.length, payload_bytes: Buffer.byteLength(JSON.stringify(input)), ...stats(samples) };
}

const result = {
  node: process.version,
  platform: platform(), architecture: arch(), kernel: release(),
  cpu: cpus()[0]?.model, logical_cpus: cpus().length,
  guard: { payload_bytes: Buffer.byteLength(JSON.stringify(event)), first_call_ms: coldMs, ...stats(nativeSamples) },
  recovery_small: await measureGo(snapshot),
  recovery_full: await measureGo(fullSnapshot),
  gateway_rss_bytes: process.memoryUsage().rss,
};
console.log(JSON.stringify(result, null, 2));
