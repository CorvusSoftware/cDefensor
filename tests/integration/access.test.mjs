import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../apps/gateway/package.json", import.meta.url));
const { PermissionFlagsBits } = require("discord.js");
import { inspectMemberAccess } from "../../apps/gateway/dist/permissions/access.js";
import { handleAccess } from "../../apps/gateway/dist/commands/access.js";

const guildId = "9007199254740993";
const owner = "10", actor = "11", target = "12", bot = "13";
const noExemptions = { hasExemption() { throw new Error("unexpected exemption lookup"); } };
const role = (id, position, permissions = "0") => ({ id, position, permissions });
const member = (id, roles) => ({ user: { id }, roles });

function fixture() {
  const data = new Map([
    ["/guilds/" + guildId, { id: guildId, owner_id: owner }],
    ["/guilds/" + guildId + "/roles", [
      role(guildId, 0), role("9007199254740994", 5, "32"),
      role("9007199254740995", 5), role("100", 6), role("101", 7, "8"),
    ]],
    ["/guilds/" + guildId + "/members/" + owner, member(owner, [])],
    ["/guilds/" + guildId + "/members/" + actor, member(actor, ["9007199254740994"])],
    ["/guilds/" + guildId + "/members/" + target, member(target, ["9007199254740995"])],
    ["/guilds/" + guildId + "/members/" + bot, member(bot, ["100"])],
  ]);
  const calls = [];
  const rest = { async get(path, options) {
    calls.push(path);
    options.signal.throwIfAborted();
    if (!data.has(path)) throw new Error("synthetic API failure");
    return data.get(path);
  } };
  const path = (id) => "/guilds/" + guildId + "/members/" + id;
  const run = (actorId = actor, targetId = target) =>
    inspectMemberAccess(rest, guildId, actorId, targetId, bot, new AbortController().signal);
  return { data, calls, rest, path, run };
}

test("owner, admin and manager are distinct; equal positions use exact snowflakes", async () => {
  const f = fixture();
  assert.deepEqual(await f.run(), { tier: "MANAGER", hierarchy: "BELOW" });
  assert.deepEqual(await f.run(owner), { tier: "OWNER", hierarchy: "BELOW" });
  f.data.set(f.path(actor), member(actor, ["101"]));
  assert.deepEqual(await f.run(), { tier: "ADMIN", hierarchy: "BELOW" });
});

test("permissions revoked on fresh lookup; unauthorized caller cannot fetch target", async () => {
  const f = fixture();
  assert.equal((await f.run()).tier, "MANAGER");
  f.calls.length = 0;
  f.data.set(f.path(actor), member(actor, []));
  assert.deepEqual(await f.run(), { tier: "DENIED" });
  assert.ok(!f.calls.includes(f.path(target)));
  assert.ok(!f.calls.includes(f.path(bot)));
});

test("owner, self, bot, equal roles and higher roles cannot pass hierarchy", async () => {
  const f = fixture();
  for (const id of [owner, actor, bot]) assert.equal((await f.run(actor, id)).hierarchy, "BLOCKED");
  f.data.set(f.path(target), member(target, ["9007199254740994"]));
  assert.equal((await f.run()).hierarchy, "BLOCKED");
  f.data.set(f.path(target), member(target, ["101"]));
  assert.equal((await f.run(owner)).hierarchy, "BLOCKED");
});

test("wrong guild, wrong member, unknown roles and REST failures fail closed", async () => {
  const f = fixture();
  f.data.set("/guilds/" + guildId, { id: "42", owner_id: owner });
  await assert.rejects(f.run(), { message: "INVALID_ACCESS_CONTEXT" });
  f.data.set("/guilds/" + guildId, { id: guildId, owner_id: owner });
  f.data.set(f.path(actor), member("42", []));
  await assert.rejects(f.run(), { message: "INVALID_ACCESS_CONTEXT" });
  f.data.set(f.path(actor), member(actor, ["42"]));
  await assert.rejects(f.run(), { message: "INVALID_ACCESS_CONTEXT" });
  f.data.delete(f.path(actor));
  await assert.rejects(f.run());
});

test("command replies privately with localized fixed text and never authorizes mutations", async () => {
  const f = fixture();
  const replies = [];
  const interaction = {
    inGuild: () => true, guildId, user: { id: actor }, locale: "fr",
    client: { user: { id: bot }, rest: f.rest },
    options: { getUser: () => ({ id: target }), getBoolean: () => null },
    deferReply: async (value) => replies.push(value),
    editReply: async (value) => replies.push(value),
  };
  await handleAccess(interaction, noExemptions, new AbortController().signal, () => true);
  assert.equal(replies[0].flags, 64);
  assert.match(replies[1].content, /Gestionnaire du serveur/);
  assert.match(replies[1].content, /aucune autorisation de sanction/);
  assert.deepEqual(replies[1].allowedMentions, { parse: [] });
  replies.length = 0;
  f.data.delete(f.path(actor));
  await handleAccess(interaction, noExemptions, new AbortController().signal, () => true);
  assert.equal(replies[1].content, "Contrôle d'accès indisponible.");
  replies.length = 0;
  await handleAccess(interaction, noExemptions, new AbortController().signal, () => false);
  assert.equal(replies.length, 0);
});

test("cancelled lookup never emits a stale answer", async () => {
  const f = fixture();
  const controller = new AbortController();
  const replies = [];
  const interaction = {
    inGuild: () => true, guildId, user: { id: actor }, locale: "en",
    client: { user: { id: bot }, rest: f.rest },
    options: { getUser: () => ({ id: target }), getBoolean: () => null },
    deferReply: async () => { controller.abort(); },
    editReply: async (value) => replies.push(value),
  };
  await handleAccess(interaction, noExemptions, controller.signal, () => true);
  assert.equal(replies.length, 0);
  assert.equal(f.calls.length, 0);
});

function timeoutFixture() {
  const f = fixture();
  const moderate = String(PermissionFlagsBits.ModerateMembers);
  f.data.get("/guilds/" + guildId + "/roles").find(r => r.id === "100").permissions = moderate;
  const run = (actorId = owner, targetId = target, exempt = () => false) =>
    inspectMemberAccess(f.rest, guildId, actorId, targetId, bot, new AbortController().signal, exempt);
  return { ...f, run };
}

test("timeout assessment requires caller and bot permissions and protects administrators", async () => {
  const f = timeoutFixture();
  assert.equal((await f.run()).timeout, "PREREQUISITES_MET");
  assert.equal((await f.run(actor)).timeout, "CALLER_PERMISSION");
  const roles = f.data.get("/guilds/" + guildId + "/roles");
  roles.find(r => r.id === "100").permissions = "0";
  assert.equal((await f.run()).timeout, "BOT_PERMISSION");
  roles.find(r => r.id === "100").permissions = "8";
  roles.find(r => r.id === "9007199254740995").permissions = "8";
  assert.equal((await f.run()).timeout, "TARGET_ADMIN");
  assert.equal((await f.run(owner, owner)).timeout, "HIERARCHY");
  f.data.set(f.path(target), member(target, ["101"]));
  assert.equal((await f.run()).timeout, "HIERARCHY");
});

test("timeout reads current role IDs and refuses malformed member role lists", async () => {
  const f = timeoutFixture();
  const received = [];
  assert.equal((await f.run(owner, target, ids => { received.push(...ids); return true; })).timeout, "TRUSTED");
  assert.deepEqual(received, ["9007199254740995"]);
  for (const roles of [[guildId], ["9007199254740995", "9007199254740995"], ["42"]]) {
    f.data.set(f.path(target), member(target, roles));
    await assert.rejects(f.run(), { message: "INVALID_ACCESS_CONTEXT" });
  }
});

test("owner timeout diagnostic reads member and role exemptions afresh, scoped by guild", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-timeout-check-"));
  const storage = openStorage(directory);
  t.after(() => { storage.close(); rmSync(directory, { recursive: true, force: true }); });
  const other = "9007199254740996";
  storage.registerGuild(guildId);
  storage.registerGuild(other);
  const f = timeoutFixture();
  const replies = [];
  const interaction = {
    inGuild: () => true, guildId, user: { id: owner }, locale: "fr",
    client: { user: { id: bot }, rest: f.rest },
    options: { getUser: () => ({ id: target }), getBoolean: () => true },
    deferReply: async (value) => replies.push(value),
    editReply: async (value) => replies.push(value),
  };
  const run = async () => {
    replies.length = 0;
    await handleAccess(interaction, storage, new AbortController().signal, () => true);
    assert.equal(replies[0].flags, 64);
    return replies[1].content;
  };
  storage.setExemption(other, "member", target, true);
  storage.setExemption(other, "role", "9007199254740995", true);
  storage.setExemption(guildId, "channel", target, true);
  assert.match(await run(), /exécution désactivée/);
  storage.setExemption(guildId, "member", target, true);
  assert.match(await run(), /exemption de membre ou rôle/);
  storage.setExemption(guildId, "member", target, false);
  storage.setExemption(guildId, "role", "9007199254740995", true);
  assert.match(await run(), /exemption de membre ou rôle/);
  f.data.set(f.path(target), member(target, []));
  assert.match(await run(), /exécution désactivée/);
  assert.match(replies[1].content, /aucune autorisation de sanction/);
  interaction.user.id = actor;
  f.calls.length = 0;
  assert.equal(await run(), "Accès refusé.");
  assert.deepEqual(f.calls, ["/guilds/" + guildId]);
});

test("owner transfer and cancellation suppress timeout exemption disclosure", async () => {
  const f = timeoutFixture();
  const replies = [];
  const controller = new AbortController();
  let guildReads = 0;
  const rest = { async get(path, options) {
    if (path === "/guilds/" + guildId && ++guildReads === 3) return { id: guildId, owner_id: "99" };
    return f.rest.get(path, options);
  } };
  const interaction = {
    inGuild: () => true, guildId, user: { id: owner }, locale: "fr",
    client: { user: { id: bot }, rest },
    options: { getUser: () => ({ id: target }), getBoolean: () => true },
    deferReply: async (value) => replies.push(value),
    editReply: async (value) => replies.push(value),
  };
  await handleAccess(interaction, { hasExemption: () => true }, controller.signal, () => true);
  assert.equal(replies[1].content, "Accès refusé.");
  replies.length = 0;
  interaction.deferReply = async () => controller.abort();
  await handleAccess(interaction, noExemptions, controller.signal, () => true);
  assert.deepEqual(replies, []);
});
