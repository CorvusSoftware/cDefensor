import { ChannelType, PermissionFlagsBits, Routes } from "discord.js";
import type { REST } from "discord.js";
import { isSnowflake } from "../identifiers.js";
import { inspectMemberAccess, isGuildOwner } from "../permissions/access.js";

export type Overwrite = { allow: string; deny: string } | null;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function mask(value: unknown): value is string {
  return value === "0" || isSnowflake(value);
}
function readOverwrite(raw: unknown, guildId: string, channelId: string, memberId: string): Overwrite {
  if (!isSnowflake(guildId) || !isSnowflake(channelId) || !isSnowflake(memberId) ||
      !record(raw) || raw.id !== channelId || raw.guild_id !== guildId || raw.type !== ChannelType.GuildText ||
      !Array.isArray(raw.permission_overwrites) || raw.permission_overwrites.length > 1000) {
    throw new Error("INVALID_QUARANTINE_CONTEXT");
  }
  const seen = new Set<string>();
  let before: Overwrite = null;
  for (const row of raw.permission_overwrites as unknown[]) {
    if (!record(row) || !isSnowflake(row.id) || (row.type !== 0 && row.type !== 1) ||
        !mask(row.allow) || !mask(row.deny) || seen.has(row.id) ||
        (BigInt(row.allow) & BigInt(row.deny)) !== 0n) {
      throw new Error("INVALID_QUARANTINE_CONTEXT");
    }
    seen.add(row.id);
    if (row.id === memberId) {
      if (row.type !== 1) throw new Error("INVALID_QUARANTINE_CONTEXT");
      before = { allow: row.allow, deny: row.deny };
    }
  }
  return before;
}

export function previewSendRestriction(raw: unknown, guildId: string, channelId: string, memberId: string): {
  before: Overwrite; planned: NonNullable<Overwrite>; previous: "allow" | "deny" | "absent"; changed: boolean;
} {
  return planSendRestriction(readOverwrite(raw, guildId, channelId, memberId));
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

export async function inspectQuarantinePreview(rest: REST, guildId: string, channelId: string,
  memberId: string, actorId: string, botId: string, signal: AbortSignal,
  checkTarget?: (roleIds: readonly string[], administrator: boolean, manageRoles: boolean) => void) {
  if (![guildId, channelId, memberId, actorId, botId].every(isSnowflake)) throw new Error("INVALID_QUARANTINE_CONTEXT");
  if (!await isGuildOwner(rest, guildId, actorId, signal)) throw new Error("QUARANTINE_DENIED");
  const access = await inspectMemberAccess(rest, guildId, actorId, memberId, botId, signal, undefined, checkTarget);
  if (access.tier !== "OWNER" || access.hierarchy !== "BELOW") throw new Error("QUARANTINE_DENIED");
  const first = previewSendRestriction(await rest.get(Routes.channel(channelId), { signal }), guildId, channelId, memberId);
  const second = previewSendRestriction(await rest.get(Routes.channel(channelId), { signal }), guildId, channelId, memberId);
  if (!await isGuildOwner(rest, guildId, actorId, signal)) throw new Error("QUARANTINE_DENIED");
  signal.throwIfAborted();
  if (first.before?.allow !== second.before?.allow || first.before?.deny !== second.before?.deny) {
    throw new Error("QUARANTINE_CONTEXT_CHANGED");
  }
  return second;
}

export function sameOverwrite(left: Overwrite, right: Overwrite): boolean {
  return left?.allow === right?.allow && left?.deny === right?.deny;
}

export function compareRestriction(before: Overwrite, planned: NonNullable<Overwrite>, current: Overwrite): "unchanged" | "matches_proposed" | "conflict" {
  if (sameOverwrite(before, current)) return "unchanged";
  if (sameOverwrite(planned, current)) return "matches_proposed";
  return "conflict";
}
