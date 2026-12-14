import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { createGatewayClient, runGateway } from "../../apps/gateway/dist/discord/lifecycle.js";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";

const require = createRequire(new URL("../../apps/gateway/package.json", import.meta.url));
const { Events, GatewayIntentBits } = require("discord.js");

function setup(t) {
  const dataDirectory = mkdtempSync(join(tmpdir(), "cdefensor-discord-"));
  const client = createGatewayClient();
  const controller = new AbortController();
  const states = [];
  let ready = false;
  let destroyCount = 0;
  client.isReady = () => ready;
  client.login = async () => "synthetic-only";
  client.destroy = async () => { destroyCount++; ready = false; };
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }));
  return {
    client, controller, states, dataDirectory,
    setReady(value) { ready = value; },
    destroyed: () => destroyCount,
    run: (readyTimeoutMs = 1000) => runGateway(
      { token: "synthetic-only", dataDirectory }, client, controller.signal,
      (state) => states.push(state), readyTimeoutMs, 1000,
    ),
  };
}

test("only the Guilds intent and one shard are requested", () => {
  const client = createGatewayClient();
  assert.equal(client.options.intents.bitfield, GatewayIntentBits.Guilds);
  assert.deepEqual(client.options.shards, [0]);
  assert.equal(client.options.shardCount, 1);
});

test("ready, reconnect, resume and shutdown preserve guild registration", async (t) => {
  const s = setup(t);
  const done = s.run();
  assert.throws(() => openStorage(s.dataDirectory), { message: "STORAGE_LOCK_UNAVAILABLE" });
  s.client.guilds.cache.set("9007199254740993", { id: "9007199254740993" });
  s.setReady(true);
  s.client.emit(Events.ClientReady, s.client);
  s.client.emit(Events.GuildCreate, { id: "9007199254740994" });
  s.setReady(false);
  s.client.emit(Events.ShardDisconnect, {}, 0);
  s.client.emit(Events.ShardReconnecting, 0);
  s.client.guilds.cache.set("18446744073709551615", { id: "18446744073709551615" });
  s.setReady(true);
  s.client.emit(Events.ShardResume, 0, 1);
  s.setReady(false);
  s.client.emit(Events.ShardReconnecting, 0);
  s.setReady(true);
  s.client.emit(Events.ShardReady, 0, new Set());
  s.controller.abort();
  await done;
  assert.deepEqual(s.states, ["STARTING", "READY", "DEGRADED", "READY", "DEGRADED", "READY", "STOPPING", "STOPPED"]);
  assert.ok(s.destroyed() > 0);
  const storage = openStorage(s.dataDirectory);
  try {
    for (const id of ["9007199254740993", "9007199254740994", "18446744073709551615"]) {
      assert.equal(storage.hasGuild(id), true);
    }
  } finally { storage.close(); }
});

test("login rejection is redacted and releases storage", async (t) => {
  const s = setup(t);
  s.client.login = async () => { throw new Error("synthetic-secret-error"); };
  await assert.rejects(s.run(), { message: "DISCORD_LOGIN_FAILED" });
  assert.equal(s.states.at(-1), "STOPPED");
  openStorage(s.dataDirectory).close();
});

test("readiness timeout and invalidation stop the gateway", async (t) => {
  const s = setup(t);
  await assert.rejects(s.run(20), { message: "DISCORD_READY_TIMEOUT" });
  openStorage(s.dataDirectory).close();
  const other = setup(t);
  const done = other.run();
  other.client.emit(Events.Invalidated);
  await assert.rejects(done, { message: "DISCORD_INVALIDATED" });
  openStorage(other.dataDirectory).close();
});

test("shutdown retains reservation while login is still pending", async (t) => {
  const s = setup(t);
  let finish;
  s.client.login = () => new Promise((resolve) => { finish = resolve; });
  const done = s.run();
  s.controller.abort();
  await new Promise((resolve) => setImmediate(resolve));
  assert.throws(() => openStorage(s.dataDirectory), { message: "STORAGE_LOCK_UNAVAILABLE" });
  assert.equal(s.destroyed(), 0);
  finish("synthetic-only");
  await done;
  openStorage(s.dataDirectory).close();
});

test("invalid guild storage write causes a fail-closed shutdown", async (t) => {
  const s = setup(t);
  const done = s.run();
  s.setReady(true);
  s.client.emit(Events.ClientReady, s.client);
  s.client.emit(Events.GuildCreate, { id: "0" });
  await assert.rejects(done, { message: "STORAGE_UNAVAILABLE" });
  openStorage(s.dataDirectory).close();
});
