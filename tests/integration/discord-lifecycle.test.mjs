import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { createGatewayClient, runGateway } from "../../apps/gateway/dist/discord/lifecycle.js";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { loadGuard } from "../../apps/gateway/dist/orchestration/guard.js";

const require = createRequire(new URL("../../apps/gateway/package.json", import.meta.url));
const { Events, GatewayIntentBits } = require("discord.js");

function setup(t) {
  const dataDirectory = mkdtempSync(join(tmpdir(), "cdefensor-discord-"));
  const client = createGatewayClient();
  const controller = new AbortController();
  const states = [];
  let ready = false;
  let destroyCount = 0;
  const native = loadGuard();
  const events = [];
  const guard = { matchesRoleGrant: (...args) => native.matchesRoleGrant(...args),
    classifyRolePermissionChange: (...args) => native.classifyRolePermissionChange(...args),
    classifyRaidReview: (...args) => native.classifyRaidReview(...args),
    proposeRaidReview: (...args) => native.proposeRaidReview(...args), validateMemberJoined(payload) {
    const result = native.validateMemberJoined(payload);
    events.push(JSON.parse(result));
    return result;
  } };
  client.isReady = () => ready;
  client.login = async () => "synthetic-only";
  client.destroy = async () => { destroyCount++; ready = false; };
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }));
  return {
    client, controller, states, dataDirectory, events, guard,
    setReady(value) { ready = value; },
    destroyed: () => destroyCount,
    run: (readyTimeoutMs = 1000) => runGateway(
      { token: "synthetic-only", dataDirectory }, client, guard, controller.signal,
      (state) => states.push(state), readyTimeoutMs, 1000,
    ),
  };
}

test("only Guilds and GuildMembers intents and one shard are requested", () => {
  const client = createGatewayClient();
  assert.equal(client.options.intents.bitfield, GatewayIntentBits.Guilds | GatewayIntentBits.GuildMembers);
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

const guildId = "9007199254740993";
const joinTime = Date.parse("2026-01-01T00:00:00.000Z");
function readyGuild(s) {
  const guild = { id: guildId, available: true };
  s.client.guilds.cache.set(guildId, guild);
  s.setReady(true);
  s.client.emit(Events.ClientReady, s.client);
  return guild;
}
function member(guild, id = "18446744073709551615") {
  return { guild, id, partial: false, joinedTimestamp: joinTime, user: { id, bot: false } };
}
const turn = () => new Promise((resolve) => setImmediate(resolve));

test("member events traverse the real native guard with minimized fields and exact IDs", async (t) => {
  const s = setup(t);
  const done = s.run();
  const guild = readyGuild(s);
  s.client.emit(Events.GuildMemberAdd, { ...member(guild), nickname: "not forwarded" });
  s.client.emit(Events.GuildMemberAdd, { ...member(guild, "42"), user: { id: "42", bot: true } });
  await turn();
  s.controller.abort();
  await done;
  assert.equal(s.events.length, 2);
  const { event_id, ...event } = s.events[0];
  assert.match(event_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(event, {
    schema_version: 1, kind: "member_joined", guild_id: guildId,
    member_id: "18446744073709551615", occurred_at: "2026-01-01T00:00:00.000Z", is_bot: false,
  });
  assert.equal(s.events[1].is_bot, true);
});

test("partial and invalid member events fail closed without invoking a decision", async (t) => {
  for (const patch of [{ partial: true }, { joinedTimestamp: null }, { id: "0", user: { id: "0", bot: false } }]) {
    const s = setup(t);
    const done = s.run();
    const guild = readyGuild(s);
    s.client.emit(Events.GuildMemberAdd, { ...member(guild), ...patch });
    await assert.rejects(done, { message: "MEMBER_EVENT_REJECTED" });
    assert.equal(s.events.length, 0);
    openStorage(s.dataDirectory).close();
  }
});

test("bounded queue drains FIFO in batches and disconnect cancels pending work", async (t) => {
  const s = setup(t);
  const done = s.run();
  const guild = readyGuild(s);
  for (let i = 0; i < 32; i++) s.client.emit(Events.GuildMemberAdd, member(guild, String(i + 1)));
  await turn();
  assert.equal(s.events.length, 16);
  await turn();
  assert.deepEqual(s.events.map((event) => event.member_id), Array.from({ length: 32 }, (_, i) => String(i + 1)));
  s.client.emit(Events.GuildMemberAdd, member(guild, "100"));
  s.setReady(false);
  s.client.emit(Events.ShardReconnecting, 0);
  s.client.emit(Events.GuildMemberAdd, member(guild, "101"));
  await turn();
  assert.equal(s.events.length, 32);
  s.setReady(true);
  s.client.emit(Events.ShardResume, 0, 0);
  s.client.emit(Events.GuildMemberAdd, member(guild, "102"));
  await turn();
  assert.equal(s.events.at(-1).member_id, "102");
  s.controller.abort();
  await done;
});

test("queue saturation stops explicitly and discards unprocessed events", async (t) => {
  const s = setup(t);
  const done = s.run();
  const guild = readyGuild(s);
  for (let i = 0; i < 257; i++) s.client.emit(Events.GuildMemberAdd, member(guild, String(i + 1)));
  await assert.rejects(done, { message: "MEMBER_QUEUE_OVERFLOW" });
  assert.equal(s.events.length, 0);
  assert.deepEqual(s.states, ["STARTING", "READY", "DEGRADED", "STOPPING", "STOPPED"]);
  openStorage(s.dataDirectory).close();
});

test("unregistered guild and native failure stop the flow", async (t) => {
  const s = setup(t);
  const done = s.run();
  readyGuild(s);
  const unknown = { id: "42", available: true };
  s.client.guilds.cache.set("42", unknown);
  s.client.emit(Events.GuildMemberAdd, member(unknown));
  await assert.rejects(done, { message: "MEMBER_EVENT_REJECTED" });
  assert.equal(s.events.length, 0);
  const other = setup(t);
  other.guard.validateMemberJoined = () => { throw new Error("synthetic-private-value"); };
  const failed = other.run();
  other.client.emit(Events.GuildMemberAdd, member(readyGuild(other)));
  await assert.rejects(failed, { message: "MEMBER_EVENT_REJECTED" });
  openStorage(other.dataDirectory).close();
});

test("access command is scoped to the current guild, bounded and cancelled on disconnect", async (t) => {
  const s = setup(t);
  const done = s.run();
  readyGuild(s);
  s.client.user = { id: "13" };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  s.client.rest.get = async (path, { signal }) => {
    calls++;
    await gate;
    signal.throwIfAborted();
    if (path === "/guilds/" + guildId) return { id: guildId, owner_id: "11" };
    if (path === "/guilds/" + guildId + "/roles") return [
      { id: guildId, position: 0, permissions: "0" },
      { id: "100", position: 1, permissions: "0" },
    ];
    const id = path.split("/").at(-1);
    return { user: { id }, roles: id === "13" ? ["100"] : [] };
  };
  const replies = [];
  function interaction(id = guildId) {
    return {
      isChatInputCommand: () => true, commandName: "cdefensor-access",
      inGuild: () => true, guildId: id, client: s.client, user: { id: "11" }, locale: "en-US",
      options: { getUser: () => ({ id: "12" }), getBoolean: () => null },
      deferReply: async () => { replies.push("deferred"); },
      editReply: async (value) => { replies.push(value.content); },
    };
  }
  s.client.emit(Events.InteractionCreate, interaction("42"));
  await turn();
  assert.equal(calls, 0);
  assert.deepEqual(replies, []);
  s.client.emit(Events.InteractionCreate, interaction());
  s.client.emit(Events.InteractionCreate, interaction());
  await turn();
  assert.equal(calls, 3);
  assert.deepEqual(replies, ["deferred"]);
  s.setReady(false);
  s.client.emit(Events.ShardReconnecting, 0);
  release();
  await turn();
  assert.deepEqual(replies, ["deferred"]);
  s.setReady(true);
  s.client.emit(Events.ShardResume, 0, 0);
  s.client.emit(Events.InteractionCreate, interaction());
  await turn();
  assert.match(replies.at(-1), /Owner.*Read-only assessment/);
  s.controller.abort();
  await done;
});

test("validated arrivals are persisted once only in observe mode", async (t) => {
  const s = setup(t);
  const initial = openStorage(s.dataDirectory);
  initial.registerGuild(guildId);
  initial.setMemberPolicy(guildId, 1, "observe", 10, 60);
  initial.close();
  const done = s.run();
  const guild = readyGuild(s);
  const arrival = { ...member(guild), joinedTimestamp: Date.now() - 1000 };
  s.client.emit(Events.GuildMemberAdd, arrival);
  s.client.emit(Events.GuildMemberAdd, arrival);
  await turn();
  s.controller.abort();
  await done;
  assert.equal(s.events.length, 2);
  const db = new DatabaseSync(join(s.dataDirectory, "cdefensor.sqlite"), { readOnly: true });
  try {
    const rows = db.prepare("SELECT event_id, member_id, policy_revision FROM member_events").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event_id, s.events[0].event_id);
    assert.equal(rows[0].member_id, arrival.id);
    assert.equal(rows[0].policy_revision, 2);
  } finally { db.close(); }
});

test("threshold crossing persists a review and incident once through the real native flow", async (t) => {
  const s = setup(t);
  const initial = openStorage(s.dataDirectory);
  initial.registerGuild(guildId);
  initial.setMemberPolicy(guildId, 1, "observe", 2, 60);
  initial.close();
  const done = s.run();
  const guild = readyGuild(s);
  const timestamp = Date.now() - 1000;
  for (const id of ["41", "42", "42", "43"]) {
    s.client.emit(Events.GuildMemberAdd, { ...member(guild, id), joinedTimestamp: timestamp });
  }
  await turn();
  s.controller.abort();
  await done;
  const db = new DatabaseSync(join(s.dataDirectory, "cdefensor.sqlite"), { readOnly: true });
  try {
    const rows = db.prepare(`
      SELECT o.*, e.guild_id, e.member_id, e.policy_revision
      FROM member_observations o JOIN member_events e USING (event_id)
    `).all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event_id, s.events[1].event_id);
    assert.equal(rows[0].member_id, "42");
    assert.equal(rows[0].guild_id, guildId);
    assert.equal(rows[0].policy_revision, 2);
    assert.equal(rows[0].recommendation, "review");
    assert.equal(rows[0].reason_code, "RAID_THRESHOLD_EXCEEDED");
    assert.equal(rows[0].observed_members, 2);
    assert.equal(rows[0].severity, "moderate");
    assert.notEqual(rows[0].incident_id, rows[0].decision_id);
  } finally { db.close(); }
});

test("audit command respects guild scope and a bounded global read cadence", async t => {
  const s = setup(t);
  const done = s.run();
  readyGuild(s);
  let calls = 0;
  const replies = [];
  s.client.rest.get = async (path, { signal }) => {
    signal.throwIfAborted();
    assert.equal(path, "/guilds/" + guildId);
    calls++;
    return { id: guildId, owner_id: "11" };
  };
  function interaction(id = guildId) {
    return { isChatInputCommand: () => true, commandName: "cdefensor-audit",
      inGuild: () => true, guildId: id, client: s.client, user: { id: "11" }, locale: "en-US",
      options: { getString: () => null },
      deferReply: async () => replies.push("deferred"),
      editReply: async value => replies.push(value.content) };
  }
  try {
    s.client.emit(Events.InteractionCreate, interaction("42"));
    s.client.emit(Events.InteractionCreate, interaction());
    await turn();
    assert.equal(calls, 2);
    assert.match(replies.at(-1), /No retained actions/);
    s.client.emit(Events.InteractionCreate, interaction());
    await turn();
    assert.equal(calls, 2);
    await new Promise(resolve => setTimeout(resolve, 1050));
    s.client.emit(Events.InteractionCreate, interaction());
    await turn();
    assert.equal(calls, 4);
  } finally { s.controller.abort(); await done; }
});

test("bot audits share the global audit cooldown without blocking incident lists", async t => {
  const s = setup(t);
  const seed = openStorage(s.dataDirectory);
  const time = Date.now() - 120000;
  let id;
  try {
    seed.registerGuild(guildId);
    seed.setMemberPolicy(guildId, 1, "observe", 2, 60);
    seed.recordMemberObservation({ schema_version: 1, event_id: crypto.randomUUID(), kind: "member_joined",
      guild_id: guildId, member_id: "42", occurred_at: new Date(time).toISOString(), is_bot: true }, s.guard, time);
    id = seed.listIncidentReviews(guildId)[0].incident_id;
  } finally { seed.close(); }
  let clock = 100;
  t.mock.method(performance, "now", () => clock);
  const done = s.run();
  readyGuild(s);
  s.client.user = { id: "13" };
  const requests = [], replies = [];
  s.client.rest.get = async path => {
    requests.push(path);
    return path.endsWith("/audit-logs") ? { audit_log_entries: [] } : { id: guildId, owner_id: "11" };
  };
  async function send(commandName, operation) {
    s.client.emit(Events.InteractionCreate, { isChatInputCommand: () => true, commandName,
      inGuild: () => true, guildId, client: s.client, user: { id: "11" }, locale: "en-US",
      options: { getString(key, required) {
        if (key === "operation" && required && !operation) throw new Error("Missing operation");
        if (key === "operation") return operation;
        return key === "id" && operation === "audit" ? id : null;
      } },
      deferReply: async () => replies.push("deferred"), editReply: async value => replies.push(value.content) });
    await turn();
  }
  try {
    await send("cdefensor-incidents");
    assert.equal(replies.length, 0);
    await send("cdefensor-audit");
    clock += 999;
    await send("cdefensor-incidents", "audit");
    assert.equal(requests.length, 2);
    assert.equal(replies.length, 2);
    await send("cdefensor-incidents", "list");
    assert.ok(replies.at(-1).includes(id));
    clock++;
    await send("cdefensor-incidents", "audit");
    assert.deepEqual(requests.slice(4), ["/guilds/" + guildId, "/guilds/" + guildId + "/audit-logs", "/guilds/" + guildId]);
    assert.match(replies.at(-1), /Audit attribution uncertain/);
    await send("cdefensor-role-audit", "priority");
    await send("cdefensor-incidents", "audit");
    assert.equal(requests.length, 7);
    assert.equal(replies.length, 6);
  } finally { s.controller.abort(); await done; }
});

test("gateway records only observed in-guild role permission changes and removes listener on stop", async t => {
  const s = setup(t);
  const seed = openStorage(s.dataDirectory);
  try { seed.registerGuild(guildId); seed.setMemberPolicy(guildId, 1, "observe", 2, 60); }
  finally { seed.close(); }
  const done = s.run();
  const guild = readyGuild(s);
  const oldRole = { id: "42", guild, permissions: { bitfield: 0n } };
  const newRole = { ...oldRole, permissions: { bitfield: 8n } };
  try {
    s.client.emit(Events.GuildRoleUpdate, oldRole, oldRole);
    s.client.emit(Events.GuildRoleUpdate, oldRole, { ...newRole, id: "43" });
    s.client.emit(Events.GuildRoleUpdate, oldRole, newRole);
    s.setReady(false);
    s.client.emit(Events.ShardDisconnect, {}, 0);
    s.client.emit(Events.GuildRoleUpdate, newRole, oldRole);
  } finally { s.controller.abort(); await done; }
  assert.equal(s.client.listenerCount(Events.GuildRoleUpdate), 0);
  const storage = openStorage(s.dataDirectory);
  try {
    const rows = storage.listRoleObservations(guildId, "42");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].before_mask, "0");
    assert.equal(rows[0].after_mask, "8");
    assert.equal(rows[0].severity, "critical");
  } finally { storage.close(); }
});

test("gateway observes single-role transitions only for the same nonpartial membership", async t => {
  const s = setup(t);
  const seed = openStorage(s.dataDirectory);
  try { seed.registerGuild(guildId); seed.setMemberPolicy(guildId, 1, "observe", 2, 60); }
  finally { seed.close(); }
  const done = s.run(), guild = readyGuild(s);
  function snapshot(ids, patch = {}) {
    return { id: "42", guild, _roles: ids, partial: false, joinedTimestamp: Date.now() - 10000,
      roles: { cache: new Map([guildId, ...ids].map(id => [id, { id, guild, permissions: { bitfield: id === "43" ? 8n : 0n } }])) }, ...patch };
  }
  const joinedTimestamp = Date.now() - 10000;
  const before = snapshot([], { joinedTimestamp }), after = snapshot(["43"], { joinedTimestamp });
  try {
    s.client.emit(Events.GuildMemberUpdate, before, before);
    for (const ids of [undefined, ["45", "45"], [guildId], ["bad"], Array(1)]) {
      s.client.emit(Events.GuildMemberUpdate, before, snapshot(["45"], { joinedTimestamp, _roles: ids }));
    }
    s.client.emit(Events.GuildMemberUpdate, before, snapshot(["43", "44"], { joinedTimestamp }));
    s.client.emit(Events.GuildMemberUpdate, { ...before, partial: true }, after);
    s.client.emit(Events.GuildMemberUpdate, before, { ...after, joinedTimestamp: joinedTimestamp + 1 });
    s.client.emit(Events.GuildMemberUpdate, before, after);
    s.client.emit(Events.GuildMemberUpdate, after, before);
    s.client.emit(Events.ShardDisconnect, {}, 0);
    s.client.emit(Events.GuildMemberUpdate, before, after);
  } finally { s.controller.abort(); await done; }
  assert.equal(s.client.listenerCount(Events.GuildMemberUpdate), 0);
  const storage = openStorage(s.dataDirectory);
  try {
    const rows = storage.listMemberRoleObservations(guildId, "42");
    assert.deepEqual(rows.map(x => x.direction).sort(), ["add", "remove"]);
    assert.ok(rows.every(x => x.role_id === "43" && x.joined_ms === joinedTimestamp));
    const grant = rows.find(x => x.direction === "add"), removal = rows.find(x => x.direction === "remove");
    assert.equal(grant.role_mask, "8");
    assert.equal(grant.severity, "critical");
    assert.equal(removal.role_mask, null);
    assert.equal(removal.severity, "unclassified");
  } finally { storage.close(); }
});

test("missing cached roles cannot turn a multi-role update into a single grant or removal", async t => {
  const s = setup(t);
  const seed = openStorage(s.dataDirectory);
  try { seed.registerGuild(guildId); seed.setMemberPolicy(guildId, 1, "observe", 2, 60); }
  finally { seed.close(); }
  const done = s.run(), guild = readyGuild(s);
  const everyone = { id: guildId, guild };
  guild.roles = { everyone, cache: new Map([[guildId, everyone], ["43", { id: "43", guild, permissions: { bitfield: 8n } }]]) };
  const { GuildMember } = require("discord.js");
  const joined_at = new Date(Date.now() - 10000).toISOString();
  const snapshot = roles => new GuildMember(s.client, { user: { id: "42" }, joined_at, roles }, guild);
  try {
    const empty = snapshot([]), both = snapshot(["43", "44"]);
    assert.equal(both.roles.cache.has("44"), false);
    s.client.emit(Events.GuildMemberUpdate, empty, both);
    s.client.emit(Events.GuildMemberUpdate, both, empty);
    s.client.emit(Events.GuildMemberUpdate, empty, snapshot(["44"]));
  } finally { s.controller.abort(); await done; }
  const storage = openStorage(s.dataDirectory);
  try {
    const rows = storage.listMemberRoleObservations(guildId, "42");
    assert.deepEqual(rows.map(x => [x.direction, x.role_id, x.severity, x.role_mask]),
      [["add", "44", "unclassified", null]]);
  } finally { storage.close(); }
});

test("gateway evaluates a deferred bot arrival without another delivery after resume", async t => {
  const s = setup(t), start = Date.now();
  const seed = openStorage(s.dataDirectory);
  try { seed.registerGuild(guildId); seed.setMemberPolicy(guildId, 1, "observe", 2, 60); }
  finally { seed.close(); }
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: start });
  const done = s.run(), guild = readyGuild(s);
  const read = new DatabaseSync(join(s.dataDirectory, "cdefensor.sqlite"), { readOnly: true });
  const count = () => read.prepare("SELECT count(*) AS n FROM member_observations").get().n;
  try {
    s.client.emit(Events.GuildMemberAdd, { ...member(guild, "42"), joinedTimestamp: start + 200,
      user: { id: "42", bot: true } });
    await turn();
    t.mock.timers.tick(100);
    assert.equal(count(), 0);
    s.client.emit(Events.ShardDisconnect, {}, 0);
    t.mock.timers.tick(100);
    assert.equal(count(), 0);
    s.client.emit(Events.ShardResume, 0, 0);
    t.mock.timers.tick(100);
    assert.equal(count(), 1);
    assert.equal(read.prepare("SELECT count(*) AS n FROM deferred_member_observations").get().n, 0);
  } finally { read.close(); s.controller.abort(); await done; }
});

test("gateway drains full deferred batches across turns within a one-second window", async t => {
  const s = setup(t), start = Date.now();
  const seed = openStorage(s.dataDirectory);
  try { seed.registerGuild(guildId); seed.setMemberPolicy(guildId, 1, "observe", 161, 1); }
  finally { seed.close(); }
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: start });
  const done = s.run(), guild = readyGuild(s);
  const read = new DatabaseSync(join(s.dataDirectory, "cdefensor.sqlite"), { readOnly: true });
  const waiting = () => read.prepare("SELECT count(*) AS n FROM deferred_member_observations").get().n;
  try {
    for (let i = 1; i <= 161; i++) {
      s.client.emit(Events.GuildMemberAdd, { ...member(guild, String(i)), joinedTimestamp: start + 1 });
    }
    for (let i = 0; i < 11; i++) await turn();
    assert.equal(waiting(), 161);
    t.mock.timers.tick(100);
    assert.equal(waiting(), 145);
    for (let i = 0; i < 10; i++) await turn();
    assert.equal(waiting(), 0);
    const rows = read.prepare("SELECT observed_members FROM member_observations").all();
    assert.deepEqual(rows.map(x => x.observed_members), [161]);
  } finally { read.close(); s.controller.abort(); await done; }
});

test("role grant context uses the native guard across both journals without fetching actors", async t => {
  const s = setup(t), start = Date.now() - 120000;
  const seed = openStorage(s.dataDirectory);
  let id;
  try {
    seed.registerGuild(guildId);
    seed.setMemberPolicy(guildId, 1, "observe", 2, 60);
    seed.recordMemberRoleChange(guildId, "42", "43", start - 1, "add", start,
      { mask: "8", classify: s.guard.classifyRolePermissionChange });
    id = seed.listMemberRoleObservations(guildId, "42")[0].observation_id;
    for (const [before, after, offset] of [["0", "8", -60000], ["8", "10", 50], ["0", "8", 10], ["0", "8", -60001]]) {
      seed.recordRolePermissionChange(guildId, "43", before, after, s.guard.classifyRolePermissionChange, start + offset);
    }
  } finally { seed.close(); }
  s.client.user = { id: "13" };
  const done = s.run(), paths = [], replies = [];
  readyGuild(s);
  s.client.rest.get = async path => { paths.push(path); return { id: guildId, owner_id: "11" }; };
  try {
    s.client.emit(Events.InteractionCreate, { isChatInputCommand: () => true, commandName: "cdefensor-role-audit",
      inGuild: () => true, guildId, client: s.client, user: { id: "11" }, locale: "en",
      options: { getString: name => ({ operation: "context-member", id })[name] ?? null },
      deferReply: async () => {}, editReply: async value => replies.push(value.content) });
    await turn();
    assert.deepEqual(paths, ["/guilds/" + guildId, "/guilds/" + guildId]);
    assert.deepEqual(replies[0].match(/[+-]\d+ ms/g), ["+50 ms", "-60000 ms"]);
    assert.match(replies[0], /do not establish cause/);
  } finally { s.controller.abort(); await done; }
});

function seedExpiringMembers(t) {
  const s = setup(t), start = Date.now();
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: start });
  const seed = openStorage(s.dataDirectory);
  try { seed.registerGuild(guildId); seed.setMemberPolicy(guildId, 1, "observe", 2, 60); }
  finally { seed.close(); }
  const db = new DatabaseSync(join(s.dataDirectory, "cdefensor.sqlite"));
  t.after(() => db.close());
  const insert = db.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, 2)");
  db.exec("BEGIN");
  for (let i = 1; i <= 514; i++) {
    const at = start - 86400000 + 60000 + (i === 514 ? 1 : 0);
    insert.run(crypto.randomUUID(), guildId, String(i), new Date(at).toISOString());
  }
  db.exec("COMMIT");
  const count = () => db.prepare("SELECT count(*) AS n FROM member_events").get().n;
  const done = s.run();
  readyGuild(s);
  return { s, db, count, done };
}

test("periodic purge yields between batches and keeps the original retention cutoff", async t => {
  const { s, count, done } = seedExpiringMembers(t);
  try {
    t.mock.timers.tick(60000);
    assert.equal(count(), 258);
    t.mock.timers.tick(1);
    await turn();
    assert.equal(count(), 2);
    await turn();
    assert.equal(count(), 1);
    t.mock.timers.tick(60000);
    assert.equal(count(), 0);
  } finally { s.controller.abort(); await done; }
});

test("shutdown cancels pending purge work and startup reclaims the remainder", async t => {
  const { s, count, done } = seedExpiringMembers(t);
  t.mock.timers.tick(60000);
  s.controller.abort();
  await done;
  await turn();
  assert.equal(count(), 258);
  openStorage(s.dataDirectory).close();
  assert.equal(count(), 1);
});

test("a failed purge continuation stops the gateway without retrying", async t => {
  const { s, db, count, done } = seedExpiringMembers(t);
  try {
    t.mock.timers.tick(60000);
    db.exec("BEGIN IMMEDIATE");
    const failure = assert.rejects(done, /STORAGE_UNAVAILABLE/);
    await turn();
    s.controller.abort();
    await failure;
    assert.equal(count(), 258);
    assert.ok(s.states.includes("DEGRADED"));
  } finally { s.controller.abort(); db.exec("ROLLBACK"); }
});
