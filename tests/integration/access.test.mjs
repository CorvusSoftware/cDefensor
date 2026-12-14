import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectMemberAccess } from "../../apps/gateway/dist/permissions/access.js";
import { handleAccess } from "../../apps/gateway/dist/commands/access.js";

const guildId = "9007199254740993";
const owner = "10", actor = "11", target = "12", bot = "13";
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
    options: { getUser: () => ({ id: target }) },
    deferReply: async (value) => replies.push(value),
    editReply: async (value) => replies.push(value),
  };
  await handleAccess(interaction, new AbortController().signal, () => true);
  assert.equal(replies[0].flags, 64);
  assert.match(replies[1].content, /Gestionnaire du serveur/);
  assert.match(replies[1].content, /aucune autorisation de sanction/);
  assert.deepEqual(replies[1].allowedMentions, { parse: [] });
  replies.length = 0;
  f.data.delete(f.path(actor));
  await handleAccess(interaction, new AbortController().signal, () => true);
  assert.equal(replies[1].content, "Contrôle d'accès indisponible.");
  replies.length = 0;
  await handleAccess(interaction, new AbortController().signal, () => false);
  assert.equal(replies.length, 0);
});

test("cancelled lookup never emits a stale answer", async () => {
  const f = fixture();
  const controller = new AbortController();
  const replies = [];
  const interaction = {
    inGuild: () => true, guildId, user: { id: actor }, locale: "en",
    client: { user: { id: bot }, rest: f.rest },
    options: { getUser: () => ({ id: target }) },
    deferReply: async () => { controller.abort(); },
    editReply: async (value) => replies.push(value),
  };
  await handleAccess(interaction, controller.signal, () => true);
  assert.equal(replies.length, 0);
  assert.equal(f.calls.length, 0);
});
