import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { validateRoleSnapshot } from "../../apps/gateway/dist/orchestration/recovery.js";

const executable = fileURLToPath(new URL("../../tools/recovery/dist/recovery", import.meta.url));
const { snapshot } = JSON.parse(readFileSync(new URL("../fixtures/member-policy-incident-snapshot.v1.json", import.meta.url), "utf8"));
const raw = JSON.stringify(snapshot);

test("Gateway and Go agree on snapshot identity, count and digest", async () => {
  const receipt = await validateRoleSnapshot(executable, snapshot.guild_id, snapshot);
  assert.deepEqual(receipt, {
    schema_version: 1, guild_id: snapshot.guild_id, role_count: 2,
    sha256: createHash("sha256").update(raw).digest("hex"),
  });
  const role = { ...snapshot.roles[1], permissions: "18446744073709551615", name: "Sécurité 🛡" };
  assert.equal((await validateRoleSnapshot(executable, snapshot.guild_id, { ...snapshot, roles: [snapshot.roles[0], role] })).role_count, 2);
});

test("Go rejects malformed, noncanonical and inconsistent snapshots", () => {
  const role = snapshot.roles[1];
  const invalid = ["{", raw + " {}", raw.replace('"schema_version":1', '"schema_version":1,"schema_version":1'),
    JSON.stringify({ ...snapshot, schema_version: 2 }),
    JSON.stringify({ ...snapshot, token: "synthetic-secret" }),
    JSON.stringify({ ...snapshot, captured_at: "2026-02-30T00:00:00Z" }),
    JSON.stringify({ ...snapshot, roles: [role] }),
    JSON.stringify({ ...snapshot, roles: [snapshot.roles[0], role, role] }),
    JSON.stringify({ ...snapshot, roles: [{ ...snapshot.roles[0], managed: true }, role] }),
    JSON.stringify({ ...snapshot, roles: [snapshot.roles[0], { ...role, permissions: "18446744073709551616" }] }),
    JSON.stringify({ ...snapshot, roles: [snapshot.roles[0], { ...role, permissions: 0 }] }),
    JSON.stringify({ ...snapshot, roles: [snapshot.roles[0], { ...role, position: null }] }),
    JSON.stringify({ ...snapshot, roles: [snapshot.roles[0], { ...role, name: "a".repeat(101) }] }),
    JSON.stringify({ ...snapshot, roles: [role, ...Array(250).fill(role)] }),
    JSON.stringify({ ...snapshot, roles: [snapshot.roles[0], { ...role, name: "\ud800" }] }),
    Buffer.from([0xff])];
  for (const input of invalid) {
    const result = spawnSync(executable, [], { input, encoding: "utf8", timeout: 5000 });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim(), "INVALID_SNAPSHOT");
  }
  const oversized = spawnSync(executable, [], { input: "x".repeat(512 * 1024 + 1), encoding: "utf8", timeout: 5000 });
  assert.equal(oversized.status, 1);
  assert.equal(oversized.stderr.trim(), "PAYLOAD_TOO_LARGE");
});

test("Gateway fails closed on wrong guild, process failure and oversized input", async () => {
  await assert.rejects(validateRoleSnapshot(executable, "42", snapshot), { message: "INVALID_RECOVERY_RESPONSE" });
  await assert.rejects(validateRoleSnapshot(executable, snapshot.guild_id, 1n), { message: "INVALID_SNAPSHOT" });
  await assert.rejects(validateRoleSnapshot(executable, snapshot.guild_id, {}), { message: "RECOVERY_FAILED" });
  await assert.rejects(validateRoleSnapshot(executable + ".missing", snapshot.guild_id, snapshot), { message: "RECOVERY_FAILED" });
  await assert.rejects(validateRoleSnapshot("relative", snapshot.guild_id, snapshot), { message: "INVALID_RECOVERY_PATH" });
  await assert.rejects(validateRoleSnapshot(executable, snapshot.guild_id, "é".repeat(512 * 1024)), { message: "PAYLOAD_TOO_LARGE" });
});

test("Gateway bounds child execution and rejects forged receipts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cdefensor-recovery-"));
  const child = join(dir, "child");
  const run = () => validateRoleSnapshot(child, snapshot.guild_id, snapshot);
  const write = (body) => writeFileSync(child, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  const envKey = "CDEFENSOR_TEST_SECRET";
  const previous = process.env[envKey];
  try {
    process.env[envKey] = "synthetic-only";
    const receipt = { schema_version: 1, guild_id: snapshot.guild_id, role_count: 2,
      sha256: createHash("sha256").update(raw).digest("hex") };
    write(`test -z "\${CDEFENSOR_TEST_SECRET-}" || exit 1\n/bin/cat >/dev/null\nprintf '%s\\n' '${JSON.stringify(receipt)}'`);
    assert.deepEqual(await run(), receipt);
    write(` /bin/cat >/dev/null\nprintf '%s\\n' '${JSON.stringify({ ...receipt, sha256: "0".repeat(64) })}'`);
    await assert.rejects(run(), { message: "INVALID_RECOVERY_RESPONSE" });
    write(` /bin/cat >/dev/null\nprintf '%s\\n' '${JSON.stringify({ ...receipt, role_count: 1 })}'`);
    await assert.rejects(run(), { message: "INVALID_RECOVERY_RESPONSE" });
    const wrongGuild = { ...snapshot, guild_id: "42" };
    const wrongDigest = createHash("sha256").update(JSON.stringify(wrongGuild)).digest("hex");
    write(` /bin/cat >/dev/null\nprintf '%s\\n' '${JSON.stringify({ ...receipt, sha256: wrongDigest })}'`);
    await assert.rejects(validateRoleSnapshot(child, snapshot.guild_id, wrongGuild), { message: "INVALID_RECOVERY_RESPONSE" });
    write("/bin/cat >/dev/null\nexec /usr/bin/head -c 8192 /dev/zero");
    await assert.rejects(run(), { message: "RECOVERY_FAILED" });
    write("/bin/cat >/dev/null\nexec /bin/sleep 20");
    await assert.rejects(run(), { message: "RECOVERY_FAILED" });
  } finally {
    if (previous === undefined) delete process.env[envKey];
    else process.env[envKey] = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
