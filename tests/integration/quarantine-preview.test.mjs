import assert from "node:assert/strict";
import { test } from "node:test";
import { previewSendRestriction, inspectQuarantinePreview } from "../../apps/gateway/dist/enforcement/quarantine-preview.js";
import { handleQuarantinePreview } from "../../apps/gateway/dist/commands/quarantine-preview.js";

const guild = "9007199254740993", channel = "9007199254740994", member = "18446744073709551615", owner = "10", bot = "13";
const send = 2048n, high = 1n << 63n;
const overwrite = (allow, deny, patch = {}) => ({ id: member, type: 1, allow: String(allow), deny: String(deny), ...patch });
const channelData = (rows = []) => ({ id: channel, guild_id: guild, type: 0, permission_overwrites: rows });
const plan = rows => previewSendRestriction(channelData(rows), guild, channel, member);

test("absent overwrite differs from existing empty overwrite for exact restoration", () => {
  const missing = plan([]);
  const empty = plan([overwrite(0, 0)]);
  assert.deepEqual(missing, { before: null, planned: { allow: "0", deny: "2048" }, previous: "absent", changed: true });
  assert.deepEqual(empty.before, { allow: "0", deny: "0" });
  assert.deepEqual(empty.planned, missing.planned);
});

test("allow, deny and unset send bit retain every unrelated bit exactly", () => {
  const allowed = plan([overwrite(high | send | 64n, 1024)]);
  assert.deepEqual(allowed, { before: { allow: String(high | send | 64n), deny: "1024" },
    planned: { allow: String(high | 64n), deny: "3072" }, previous: "allow", changed: true });
  const denied = plan([overwrite(high, send | 64n)]);
  assert.equal(denied.previous, "deny");
  assert.equal(denied.changed, false);
  assert.deepEqual(denied.planned, denied.before);
  const absent = plan([overwrite(high, 64)]);
  assert.equal(absent.previous, "absent");
  assert.deepEqual(absent.planned, { allow: String(high), deny: "2112" });
});

test("foreign channels, invalid overwrites and oversized responses fail closed", () => {
  for (const raw of [
    { ...channelData(), guild_id: "42" }, { ...channelData(), id: "42" },
    { ...channelData(), type: 11 }, { ...channelData(), permission_overwrites: null },
    channelData([overwrite(send, send)]), channelData([overwrite(0, 0), overwrite(0, 0)]),
    channelData([overwrite("01", 0)]), channelData([overwrite("18446744073709551616", 0)]),
    channelData([overwrite(0, 0, { type: 0 })]),
    channelData(Array.from({ length: 1001 }, (_, i) => overwrite(0, 0, { id: String(i + 1) }))),
  ]) assert.throws(() => previewSendRestriction(raw, guild, channel, member), { message: "INVALID_QUARANTINE_CONTEXT" });
});

function fixture({ rows = [], changed = false, transferred = false, cancel = false } = {}) {
  const calls = [], controller = new AbortController();
  let guildReads = 0, channelReads = 0;
  const rest = { async get(path, { signal }) {
    signal.throwIfAborted();
    calls.push(path);
    if (path === "/guilds/" + guild) return { id: guild, owner_id: transferred && ++guildReads === 3 ? "99" : owner };
    if (path.endsWith("/roles")) return [{ id: guild, position: 0, permissions: "0" }, { id: "100", position: 3, permissions: "0" }];
    if (path.endsWith("/" + owner)) return { user: { id: owner }, roles: [] };
    if (path.endsWith("/" + bot)) return { user: { id: bot }, roles: ["100"] };
    if (path.endsWith("/" + member)) return { user: { id: member }, roles: [] };
    if (path === "/channels/" + channel) {
      if (cancel) controller.abort();
      return channelData(changed && ++channelReads === 2 ? [overwrite(64, 0)] : rows);
    }
    throw Error("unexpected route");
  } };
  return { calls, controller, rest, run: (actor = owner, target = member) =>
    inspectQuarantinePreview(rest, guild, channel, target, actor, bot, controller.signal) };
}

test("owner preview rereads the overwrite, detects conflicts and refuses other actors", async () => {
  const f = fixture();
  assert.equal((await f.run()).before, null);
  assert.equal(f.calls.filter(x => x === "/channels/" + channel).length, 2);
  await assert.rejects(f.run("99"), { message: "QUARANTINE_DENIED" });
  await assert.rejects(f.run(owner, owner), { message: "QUARANTINE_DENIED" });
  await assert.rejects(fixture({ changed: true }).run(), { message: "QUARANTINE_CONTEXT_CHANGED" });
  await assert.rejects(fixture({ transferred: true }).run(), { message: "QUARANTINE_DENIED" });
  await assert.rejects(fixture({ cancel: true }).run());
});

test("command displays exact restoration privately without a mutation capability", async () => {
  const f = fixture({ rows: [overwrite(2048, 64)] });
  const replies = [];
  const interaction = {
    inGuild: () => true, guildId: guild, user: { id: owner }, locale: "fr",
    client: { user: { id: bot }, rest: f.rest },
    options: { getString: name => ({ member, channel })[name] },
    deferReply: async value => replies.push(value),
    editReply: async value => replies.push(value),
  };
  await handleQuarantinePreview(interaction, f.controller.signal, () => true);
  assert.equal(replies[0].flags, 64);
  assert.match(replies[1].content, /allow=2048, deny=64/);
  assert.match(replies[1].content, /allow=0, deny=2112/);
  assert.match(replies[1].content, /Aucune écriture Discord/);
  assert.deepEqual(replies[1].allowedMentions, { parse: [] });
  replies.length = 0;
  interaction.user.id = "99";
  await handleQuarantinePreview(interaction, f.controller.signal, () => true);
  assert.equal(replies[1].content, "Aperçu indisponible ou refusé.");
  replies.length = 0;
  interaction.user.id = owner;
  await handleQuarantinePreview(interaction, f.controller.signal, () => false);
  assert.equal(replies.length, 0);
});
