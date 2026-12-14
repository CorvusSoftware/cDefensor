import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadGatewayConfig } from "../../apps/gateway/dist/configuration.js";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-startup-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("configuration validates opaque credentials and dedicated absolute storage", () => {
  const token = "synthetic-only";
  assert.deepEqual(loadGatewayConfig({ DISCORD_TOKEN: token }), { token, dataDirectory: "/data", manualTimeoutGuild: undefined, manualQuarantineGuild: undefined });
  assert.equal(loadGatewayConfig({ DISCORD_TOKEN: token, CDEFENSOR_MANUAL_TIMEOUT_GUILD: "42" }).manualTimeoutGuild, "42");
  assert.throws(() => loadGatewayConfig({ DISCORD_TOKEN: token, CDEFENSOR_MANUAL_TIMEOUT_GUILD: "0" }));
  assert.equal(loadGatewayConfig({ DISCORD_TOKEN: token, CDEFENSOR_MANUAL_QUARANTINE_GUILD: "42" }).manualQuarantineGuild, "42");
  assert.throws(() => loadGatewayConfig({ DISCORD_TOKEN: token, CDEFENSOR_MANUAL_QUARANTINE_GUILD: "0" }));
  for (const value of [undefined, "", "bad token", "bad\nvalue", "é", "x".repeat(513)]) {
    assert.throws(() => loadGatewayConfig({ DISCORD_TOKEN: value }), { message: "INVALID_DISCORD_TOKEN" });
  }
  for (const path of ["", "relative", "/", "/tmp/..", "/tmp/\0bad"]) {
    assert.throws(() => loadGatewayConfig({ DISCORD_TOKEN: token, CDEFENSOR_DATA_DIR: path }), { message: "INVALID_DATA_DIRECTORY" });
  }
});

test("preflight fails before touching storage on invalid config and never prints credentials", (t) => {
  const directory = join(temporary(t), "data");
  const entry = fileURLToPath(new URL("../../apps/gateway/dist/gateway-check.js", import.meta.url));
  const run = (token) => spawnSync(process.execPath, [...process.execArgv, entry], {
    env: { ...process.env, CDEFENSOR_DATA_DIR: directory, DISCORD_TOKEN: token },
    encoding: "utf8", timeout: 5000,
  });
  const invalid = run("synthetic invalid");
  assert.equal(invalid.status, 1);
  assert.equal(existsSync(directory), false);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /GATEWAY_PREFLIGHT_FAILED/);
  assert.doesNotMatch(invalid.stderr, /synthetic invalid/);
  const valid = run("synthetic-only");
  assert.equal(valid.status, 0);
  assert.equal(valid.stdout.trim(), "GATEWAY_PREFLIGHT_READY");
  assert.doesNotMatch(valid.stdout + valid.stderr, /synthetic-only/);
});

test("reservation excludes another open until close and survives normal writes", (t) => {
  const directory = temporary(t);
  const storage = openStorage(directory);
  try {
    assert.throws(() => openStorage(directory), { message: "STORAGE_LOCK_UNAVAILABLE" });
    storage.registerGuild("9007199254740993");
  } finally { storage.close(); }
  storage.close();
  const reopened = openStorage(directory);
  try { assert.equal(reopened.hasGuild("9007199254740993"), true); }
  finally { reopened.close(); }
});

test("another process is refused and OS releases reservation after SIGKILL", { timeout: 10000 }, async (t) => {
  const directory = temporary(t);
  const moduleUrl = new URL("../../apps/gateway/dist/persistence/storage.js", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { openStorage } from ${JSON.stringify(moduleUrl)};
    const storage = openStorage(process.argv[1]);
    storage.registerGuild("9007199254740993");
    console.log("READY");
    // Keep the storage handle reachable until SIGKILL, even across garbage collection.
    setInterval(() => storage.hasGuild("9007199254740993"), 1000);
  `, directory], { stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(child, "exit");
  try {
    const ready = await Promise.race([
      once(child.stdout, "data").then(([data]) => String(data)),
      exited.then(() => { throw new Error("Child exited before acquiring reservation"); }),
    ]);
    assert.equal(ready.trim(), "READY");
    assert.throws(() => openStorage(directory), { message: "STORAGE_LOCK_UNAVAILABLE" });
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
  const storage = openStorage(directory);
  try { assert.equal(storage.hasGuild("9007199254740993"), true); }
  finally { storage.close(); }
});
