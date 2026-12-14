import { ChannelType, PermissionFlagsBits, Routes } from "discord.js";
import type { REST } from "discord.js";
import { isSnowflake } from "../identifiers.js";
import { inspectMemberAccess, isGuildOwner } from "../permissions/access.js";
import type { ChannelPermissionSubject } from "../permissions/access.js";

export type Overwrite = { allow: string; deny: string } | null;
type ChannelOverwrite = NonNullable<Overwrite> & { type: 0 | 1 };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function mask(value: unknown): value is string {
  return value === "0" || isSnowflake(value);
}
function readOverwrites(raw: unknown, guildId: string, channelId: string, memberId: string): Map<string, ChannelOverwrite> {
  if (!isSnowflake(guildId) || !isSnowflake(channelId) || !isSnowflake(memberId) ||
      !record(raw) || raw.id !== channelId || raw.guild_id !== guildId || raw.type !== ChannelType.GuildText ||
      !Array.isArray(raw.permission_overwrites) || raw.permission_overwrites.length > 1000) {
    throw new Error("INVALID_QUARANTINE_CONTEXT");
  }
  const overwrites = new Map<string, ChannelOverwrite>();
  for (const row of raw.permission_overwrites as unknown[]) {
    if (!record(row) || !isSnowflake(row.id) || (row.type !== 0 && row.type !== 1) ||
        !mask(row.allow) || !mask(row.deny) || overwrites.has(row.id) ||
        (BigInt(row.allow) & BigInt(row.deny)) !== 0n) {
      throw new Error("INVALID_QUARANTINE_CONTEXT");
    }
    if ((row.id === memberId && row.type !== 1) || (row.id === guildId && row.type !== 0)) {
      throw new Error("INVALID_QUARANTINE_CONTEXT");
    }
    overwrites.set(row.id, { type: row.type, allow: row.allow, deny: row.deny });
  }
  return overwrites;
}

function memberOverwrite(overwrites: Map<string, ChannelOverwrite>, id: string): Overwrite {
  const row = overwrites.get(id);
  if (!row) return null;
  if (row.type !== 1) throw new Error("INVALID_QUARANTINE_CONTEXT");
  return { allow: row.allow, deny: row.deny };
}

export function previewSendRestriction(raw: unknown, guildId: string, channelId: string, memberId: string): {
  before: Overwrite; planned: NonNullable<Overwrite>; previous: "allow" | "deny" | "absent"; changed: boolean;
} {
  return planSendRestriction(memberOverwrite(readOverwrites(raw, guildId, channelId, memberId), memberId));
}

export function planSendRestriction(before: Overwrite): {
  before: Overwrite; planned: NonNullable<Overwrite>; previous: "allow" | "deny" | "absent"; changed: boolean;
} {
  if (before !== null && (!mask(before.allow) || !mask(before.deny) ||
      (BigInt(before.allow) & BigInt(before.deny)) !== 0n)) throw new Error("INVALID_QUARANTINE_CONTEXT");
  const allow = BigInt(before?.allow ?? "0");
  const deny = BigInt(before?.deny ?? "0");
  const bit = PermissionFlagsBits.SendMessages;
  const previous = (allow & bit) !== 0n ? "allow" : (deny & bit) !== 0n ? "deny" : "absent";
  const planned = { allow: (allow & ~bit).toString(), deny: (deny | bit).toString() };
  return { before, planned, previous, changed: previous !== "deny" };
}

function has(permissions: bigint, bits: bigint): boolean {
  return (permissions & PermissionFlagsBits.Administrator) !== 0n || (permissions & bits) === bits;
}

// Evaluate channel overwrite precedence for the narrowly scoped text-channel plan.
function channelPermissions(overwrites: Map<string, ChannelOverwrite>, guildId: string,
  memberId: string, subject: ChannelPermissionSubject, individual: Overwrite): bigint {
  let permissions = subject.permissions;
  if (has(permissions, PermissionFlagsBits.Administrator)) return permissions;
  const everyone = overwrites.get(guildId);
  if (everyone) permissions = (permissions & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
  let allow = 0n, deny = 0n;
  for (const id of subject.roleIds) {
    const row = overwrites.get(id);
    if (!row) continue;
    if (row.type !== 0) throw new Error("INVALID_QUARANTINE_CONTEXT");
    allow |= BigInt(row.allow);
    deny |= BigInt(row.deny);
  }
  permissions = (permissions & ~deny) | allow;
  if (individual) permissions = (permissions & ~BigInt(individual.deny)) | BigInt(individual.allow);
  return permissions & ~PermissionFlagsBits.Administrator;
}

function assess(raw: unknown, guildId: string, channelId: string, memberId: string, botId: string,
  target: ChannelPermissionSubject, bot: ChannelPermissionSubject) {
  const overwrites = readOverwrites(raw, guildId, channelId, memberId);
  const plan = planSendRestriction(memberOverwrite(overwrites, memberId));
  const viewSend = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages;
  const before = channelPermissions(overwrites, guildId, memberId, target, plan.before);
  const after = channelPermissions(overwrites, guildId, memberId, target, plan.planned);
  const botChannel = channelPermissions(overwrites, guildId, botId, bot, memberOverwrite(overwrites, botId));
  const touched = BigInt(plan.planned.allow) | BigInt(plan.planned.deny) |
    BigInt(plan.before?.allow ?? "0") | BigInt(plan.before?.deny ?? "0");
  // Conservative: require every submitted/restored bit at guild level, plus channel access
  // and ManageRoles. Do not rely on the API's parent-channel/overwrite exceptions.
  const botCanEdit = has(bot.permissions, touched | PermissionFlagsBits.ManageRoles) &&
    has(botChannel, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageRoles);
  return { ...plan, rootChannel: record(raw) && raw.parent_id === null, targetCanSend: has(before, viewSend), targetCanSendAfter: has(after, viewSend), botCanEdit };
}

export async function inspectQuarantinePreview(rest: REST, guildId: string, channelId: string,
  memberId: string, actorId: string, botId: string, signal: AbortSignal,
  checkTarget?: (roleIds: readonly string[], administrator: boolean, manageRoles: boolean) => void,
  recheckSubjects = false) {
  if (![guildId, channelId, memberId, actorId, botId].every(isSnowflake)) throw new Error("INVALID_QUARANTINE_CONTEXT");
  if (!await isGuildOwner(rest, guildId, actorId, signal)) throw new Error("QUARANTINE_DENIED");
  async function readSubjects() {
    let subjects: { target: ChannelPermissionSubject; bot: ChannelPermissionSubject; joinedAt: string | null } | undefined;
    const access = await inspectMemberAccess(rest, guildId, actorId, memberId, botId, signal, undefined,
      (target, bot, rawTarget) => {
        const joined = record(rawTarget) && typeof rawTarget.joined_at === "string" ? Date.parse(rawTarget.joined_at) : NaN;
        subjects = { target, bot, joinedAt: Number.isFinite(joined) ? new Date(joined).toISOString() : null };
      });
    if (access.tier !== "OWNER" || access.hierarchy !== "BELOW" || !subjects) throw new Error("QUARANTINE_DENIED");
    return subjects;
  }
  const initial = await readSubjects();
  const first = assess(await rest.get(Routes.channel(channelId), { signal }), guildId, channelId, memberId, botId, initial.target, initial.bot);
  const subjects = recheckSubjects ? await readSubjects() : initial;
  const sameSubject = (a: ChannelPermissionSubject, b: ChannelPermissionSubject) =>
    a.permissions === b.permissions && a.roleIds.length === b.roleIds.length &&
    [...a.roleIds].sort().join(",") === [...b.roleIds].sort().join(",");
  if (initial.joinedAt !== subjects.joinedAt || !sameSubject(initial.target, subjects.target) ||
      !sameSubject(initial.bot, subjects.bot)) throw new Error("QUARANTINE_CONTEXT_CHANGED");
  const second = assess(await rest.get(Routes.channel(channelId), { signal }), guildId, channelId, memberId, botId, subjects.target, subjects.bot);
  if (!await isGuildOwner(rest, guildId, actorId, signal)) throw new Error("QUARANTINE_DENIED");
  signal.throwIfAborted();
  if (!sameOverwrite(first.before, second.before) || first.targetCanSend !== second.targetCanSend ||
      first.targetCanSendAfter !== second.targetCanSendAfter || first.botCanEdit !== second.botCanEdit ||
      first.rootChannel !== second.rootChannel) {
    throw new Error("QUARANTINE_CONTEXT_CHANGED");
  }
  checkTarget?.(subjects.target.roleIds, has(subjects.target.permissions, PermissionFlagsBits.Administrator), second.botCanEdit);
  return { ...second, joinedAt: subjects.joinedAt };
}

export function sameOverwrite(left: Overwrite, right: Overwrite): boolean {
  return left?.allow === right?.allow && left?.deny === right?.deny;
}

export function compareRestriction(before: Overwrite, planned: NonNullable<Overwrite>, current: Overwrite): "unchanged" | "matches_proposed" | "conflict" {
  if (sameOverwrite(before, current)) return "unchanged";
  if (sameOverwrite(planned, current)) return "matches_proposed";
  return "conflict";
}
