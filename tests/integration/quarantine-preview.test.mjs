import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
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

function fixture({ rows = [], changed = false, transferred = false, cancel = false, secondRows, targetRoles = [], extraRoles = [], everyonePermissions = "3072", botPermissions = "268435456" } = {}) {
  const calls = [], controller = new AbortController();
  let guildReads = 0, channelReads = 0;
  const rest = { async get(path, { signal }) {
    signal.throwIfAborted();
    calls.push(path);
    if (path === "/guilds/" + guild) return { id: guild, owner_id: transferred && ++guildReads === 3 ? "99" : owner };
    if (path.endsWith("/roles")) return [{ id: guild, position: 0, permissions: everyonePermissions }, { id: "100", position: 3, permissions: botPermissions }, ...extraRoles];
    if (path.endsWith("/" + owner)) return { user: { id: owner }, roles: [] };
    if (path.endsWith("/" + bot)) return { user: { id: bot }, roles: ["100"] };
    if (path.endsWith("/" + member)) return { user: { id: member }, roles: targetRoles };
    if (path === "/channels/" + channel) {
      if (cancel) controller.abort();
      channelReads++;
      return channelData(channelReads === 2 && secondRows ? secondRows : changed && channelReads === 2 ? [overwrite(64, 0)] : rows);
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
  await handleQuarantinePreview(interaction, {}, f.controller.signal, () => true);
  assert.equal(replies[0].flags, 64);
  assert.match(replies[1].content, /allow=2048, deny=64/);
  assert.match(replies[1].content, /allow=0, deny=2112/);
  assert.match(replies[1].content, /Aucune écriture Discord/);
  assert.deepEqual(replies[1].allowedMentions, { parse: [] });
  replies.length = 0;
  interaction.user.id = "99";
  await handleQuarantinePreview(interaction, {}, f.controller.signal, () => true);
  assert.equal(replies[1].content, "Aperçu indisponible ou refusé.");
  replies.length = 0;
  interaction.user.id = owner;
  await handleQuarantinePreview(interaction, {}, f.controller.signal, () => false);
  assert.equal(replies.length, 0);
});

function local(t) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-quarantine-plan-"));
  let storage = openStorage(directory);
  t.after(() => { storage.close(); rmSync(directory, { recursive: true, force: true }); });
  storage.registerGuild(guild);
  return { directory, storage: () => storage, restart() { storage.close(); storage = openStorage(directory); } };
}

test("plans retain exact absent/empty distinction across restart and reject replacement", t => {
  const s = local(t), now = Date.now();
  const first = s.storage().saveQuarantinePlan(guild, channel, member, owner, null, now);
  assert.equal(first.before, null);
  s.restart();
  assert.deepEqual(s.storage().getQuarantinePlan(guild, first.plan_id, now), first);
  assert.equal(s.storage().saveQuarantinePlan(guild, channel, member, owner, null, now + 1).plan_id, first.plan_id);
  assert.throws(() => s.storage().saveQuarantinePlan(guild, channel, member, owner, { allow: "0", deny: "0" }, now + 1),
    { message: "QUARANTINE_PLAN_CONFLICT" });
  s.storage().discardQuarantinePlan(guild, first.plan_id, now + 1);
  const empty = s.storage().saveQuarantinePlan(guild, channel, member, owner, { allow: "0", deny: "0" }, now + 2);
  assert.notEqual(empty.plan_id, first.plan_id);
  assert.deepEqual(empty.before, { allow: "0", deny: "0" });
});

test("plan bounds, tenant isolation, expiry and no-op refusal", t => {
  const s = local(t), now = Date.now(), other = "99";
  s.storage().registerGuild(other);
  const first = s.storage().saveQuarantinePlan(guild, channel, member, owner, null, now);
  assert.throws(() => s.storage().getQuarantinePlan(other, first.plan_id, now));
  assert.throws(() => s.storage().discardQuarantinePlan(other, first.plan_id, now));
  assert.throws(() => s.storage().saveQuarantinePlan(guild, channel, "42", owner, { allow: "0", deny: "2048" }, now));
  for (let i = 1; i <= 31; i++) s.storage().saveQuarantinePlan(guild, channel, String(i), owner, null, now);
  assert.throws(() => s.storage().saveQuarantinePlan(guild, channel, "42", owner, null, now), { message: "QUARANTINE_PLAN_CAPACITY" });
  s.storage().saveQuarantinePlan(other, channel, "42", owner, null, now);
  assert.throws(() => s.storage().getQuarantinePlan(guild, first.plan_id, now + 600000));
  s.storage().purgeQuarantinePlans(now + 600000);
  assert.notEqual(s.storage().saveQuarantinePlan(guild, channel, member, owner, null, now + 600000).plan_id, first.plan_id);
});

test("v7 migration preserves guild policy and creates empty plan table", t => {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-quarantine-migration-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    for (const migration of ["001_guilds.sql", "002_guild_exemptions.sql", "003_member_policies.sql",
      "004_member_events.sql", "005_member_observations.sql", "006_incident_reviews.sql", "007_manual_timeouts.sql"]) {
      db.exec(readFileSync(new URL("../../database/migrations/" + migration, import.meta.url), "utf8"));
    }
    db.prepare("INSERT INTO guilds VALUES (?)").run(guild);
    db.exec("PRAGMA user_version = 7");
  } finally { db.close(); }
  const storage = openStorage(directory);
  try {
    assert.equal(storage.getMemberPolicy(guild).raid_mode, "disabled");
    const plan = storage.saveQuarantinePlan(guild, channel, member, owner, null);
    assert.equal(storage.getQuarantinePlan(guild, plan.plan_id).before, null);
  } finally { storage.close(); }
});

async function operate(s, operation, id, rows = [], actor = owner, patch = {}) {
  const f = fixture({ rows, ...patch }), replies = [];
  let memberReads = 0;
  const rest = { async get(path, options) {
    const value = await f.rest.get(path, options);
    if (path === "/channels/" + channel && patch.root) value.parent_id = null;
    if (path.endsWith("/" + member) && patch.joins) value.joined_at = patch.joins[memberReads++];
    if (path.endsWith("/roles")) {
      if (patch.admin) value[0].permissions = "8";
      if (patch.noManage) value[1].permissions = "0";
    }
    return value;
  } };
  const interaction = {
    inGuild: () => true, guildId: guild, user: { id: actor }, locale: "fr",
    client: { user: { id: bot }, rest },
    options: { getString: name => ({ operation, id, member: id ? null : member, channel: id ? null : channel })[name] },
    deferReply: async value => replies.push(value),
    editReply: async value => replies.push(value),
  };
  await handleQuarantinePreview(interaction, s.storage(), f.controller.signal, () => true);
  return replies[1].content;
}

test("owner saves and compares without writing Discord; divergent bits are conflicts", async t => {
  const s = local(t);
  const saved = await operate(s, "save", null);
  const id = saved.match(/[0-9a-f]{8}-[0-9a-f-]{27}/)?.[0];
  assert.ok(id, saved);
  s.restart();
  assert.match(await operate(s, "check", id), /Règle précédente inchangée/);
  assert.match(await operate(s, "check", id, [overwrite(0, 2048)]), /effet non attribué/);
  assert.match(await operate(s, "check", id, [overwrite(64, 2048)]), /Conflit/);
  assert.match(await operate(s, "check", id, [], "99"), /refusé/);
  assert.match(await operate(s, "discard", id), /Plan supprimé localement/);
  assert.throws(() => s.storage().getQuarantinePlan(guild, id));
});

test("save refuses trusted target, administrator, missing ManageRoles or non-owner", async t => {
  const s = local(t);
  s.storage().setExemption(guild, "member", member, true);
  assert.match(await operate(s, "save", null), /refusé/);
  s.storage().setExemption(guild, "member", member, false);
  assert.match(await operate(s, "save", null, [], owner, { admin: true }), /refusé/);
  assert.match(await operate(s, "save", null, [], owner, { noManage: true }), /refusé/);
  assert.match(await operate(s, "save", null, [], "99"), /refusé/);
  assert.match(await operate(s, "save", null), /Plan local enregistré/);
});

const rule = (id, type, allow, deny) => overwrite(allow, deny, { id, type });
const roleA = "101", roleB = "102";
const extraRoles = [{ id: roleA, position: 1, permissions: "0" }, { id: roleB, position: 2, permissions: "0" }];

test("channel overwrite precedence is everyone, aggregate roles, then member", async () => {
  const rows = [rule(guild, 0, 0, send), rule(roleA, 0, 0, send), rule(roleB, 0, send, 0)];
  const f = fixture({ rows, extraRoles, targetRoles: [roleA, roleB] });
  const result = await f.run();
  assert.equal(result.targetCanSend, true);
  assert.equal(result.targetCanSendAfter, false);
  assert.equal((await fixture({ rows: [...rows, overwrite(0, send)], extraRoles, targetRoles: [roleA, roleB] }).run()).targetCanSend, false);
  assert.equal((await fixture({ rows: [rule(guild, 0, 0, send), overwrite(send, 0)] }).run()).targetCanSend, true);
});

test("view channel denial and administrator bypass are reflected in the diagnostic", async () => {
  const invisible = await fixture({ rows: [overwrite(0, 1024)] }).run();
  assert.equal(invisible.targetCanSend, false);
  assert.equal(invisible.targetCanSendAfter, false);
  const admin = await fixture({ everyonePermissions: "8" }).run();
  assert.equal(admin.targetCanSend, true);
  assert.equal(admin.targetCanSendAfter, true);
  const channelAdmin = await fixture({ rows: [overwrite(8, 0)] }).run();
  // Channel overwrites cannot confer the guild Administrator bypass.
  assert.equal(channelAdmin.targetCanSendAfter, false);
});

test("bot must see channel, retain ManageRoles and possess submitted/restored bits", async () => {
  assert.equal((await fixture().run()).botCanEdit, true);
  for (const rows of [[rule(bot, 1, 0, 1024)], [rule("100", 0, 0, 268435456)], [overwrite(high, 0)]]) {
    assert.equal((await fixture({ rows }).run()).botCanEdit, false);
  }
  assert.equal((await fixture({ botPermissions: "8", rows: [rule(bot, 1, 0, 1024)] }).run()).botCanEdit, true);
});

test("changed relevant channel permissions during two reads reject the preview", async () => {
  await assert.rejects(fixture({ secondRows: [rule(guild, 0, 0, send)] }).run(),
    { message: "QUARANTINE_CONTEXT_CHANGED" });
  await assert.rejects(fixture({ secondRows: [rule(bot, 1, 0, 268435456)] }).run(),
    { message: "QUARANTINE_CONTEXT_CHANGED" });
  await assert.rejects(fixture({ rows: [rule(roleA, 1, 0, send)], extraRoles, targetRoles: [roleA] }).run(),
    { message: "INVALID_QUARANTINE_CONTEXT" });
});

test("saving requires an actual channel-permission reduction and bot prerequisites", async t => {
  const s = local(t);
  for (const rows of [[rule(guild, 0, 0, send)], [overwrite(0, 1024)], [rule(bot, 1, 0, 268435456)], [overwrite(high, 0)]]) {
    assert.match(await operate(s, "save", null, rows), /refusé/);
  }
  s.storage().setExemption(guild, "role", roleA, true);
  assert.match(await operate(s, "save", null, [], owner, { extraRoles, targetRoles: [roleA] }), /refusé/);
  s.storage().setExemption(guild, "role", roleA, false);
  const saved = await operate(s, "save", null, [], owner, { extraRoles, targetRoles: [roleA] });
  assert.match(saved, /Plan local enregistré/);
  assert.match(saved, /avant\/après: Oui \/ Non/);
});

test("saved root-channel plans require a stable membership across save and check", async t => {
  const s = local(t);
  const joined = "2026-03-01T10:00:00.000Z", later = "2026-03-01T10:00:00.001Z";
  const request = (op, id, first, second = first) =>
    operate(s, op, id, [], owner, { root: true, joins: [first, second] });
  assert.match(await request("save", null, joined, later), /refusé/);
  assert.match(await request("save", null, null), /refusé/);
  assert.match(await request("save", null, "2026-02-29T10:00:00.000Z"), /refusé/);
  const saved = await request("save", null, joined);
  const id = saved.match(/[0-9a-f]{8}-[0-9a-f-]{27}/)?.[0];
  assert.ok(id, saved);
  s.restart();
  assert.match(await request("check", id, "2026-03-01T11:00:00.000000+01:00"), /inchangée/);
  for (const date of [later, null, "2026-02-29T10:00:00.000Z"]) {
    assert.match(await request("check", id, date), /refusé/);
    assert.match(await request("check", id, joined, date), /refusé/);
  }
  assert.match(await operate(s, "check", id, [], owner, { joins: [joined, joined] }), /refusé/);
  assert.equal(s.storage().getQuarantinePlan(guild, id).joined_at, joined);
  assert.match(await operate(s, "discard", id), /supprimé/);
});
