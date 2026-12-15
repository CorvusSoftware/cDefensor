import { PermissionFlagsBits, Routes } from "discord.js";
import type { REST } from "discord.js";

import { isSnowflake as snowflake } from "../identifiers.js";
import type { ExemptionKind } from "../persistence/storage.js";
type Role = { id: string; position: number; permissions: bigint };
export type PermissionSubject = { permissions: bigint; roleIds: readonly string[] };
type Tier = "OWNER" | "ADMIN" | "MANAGER";
type TimeoutCheck = "HIERARCHY" | "CALLER_PERMISSION" | "BOT_PERMISSION" | "TARGET_ADMIN" | "TRUSTED" | "PREREQUISITES_MET";
type Access = { tier: Tier; hierarchy: "BELOW" | "BLOCKED"; timeout?: TimeoutCheck } | { tier: "DENIED" };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rolesFrom(value: unknown, guildId: string): Map<string, Role> {
  if (!Array.isArray(value) || value.length < 1 || value.length > 250) throw new Error("INVALID_ACCESS_CONTEXT");
  const roles = new Map<string, Role>();
  for (const item of value as unknown[]) {
    if (!record(item) || !snowflake(item.id) || typeof item.position !== "number" ||
        !Number.isSafeInteger(item.position) || item.position < 0 ||
        typeof item.permissions !== "string" ||
        !(item.permissions === "0" || snowflake(item.permissions)) || roles.has(item.id)) {
      throw new Error("INVALID_ACCESS_CONTEXT");
    }
    roles.set(item.id, { id: item.id, position: item.position, permissions: BigInt(item.permissions) });
  }
  if (!roles.has(guildId)) throw new Error("INVALID_ACCESS_CONTEXT");
  return roles;
}

function higher(left: Role, right: Role, guildId: string): boolean {
  if (left.id === right.id || left.id === guildId) return false;
  if (right.id === guildId) return true;
  return left.position > right.position ||
    (left.position === right.position && BigInt(left.id) < BigInt(right.id));
}

function memberFrom(value: unknown, id: string, guildId: string, roles: Map<string, Role>) {
  if (!record(value) || !record(value.user) || value.user.id !== id ||
      !Array.isArray(value.roles) || value.roles.length > 250) {
    throw new Error("INVALID_ACCESS_CONTEXT");
  }
  const everyone = roles.get(guildId);
  if (!everyone) throw new Error("INVALID_ACCESS_CONTEXT");
  let highest = everyone;
  let permissions = everyone.permissions;
  const roleIds = new Set<string>();
  for (const roleId of value.roles as unknown[]) {
    if (!snowflake(roleId)) throw new Error("INVALID_ACCESS_CONTEXT");
    const role = roles.get(roleId);
    if (roleIds.has(roleId) || roleId === guildId) throw new Error("INVALID_ACCESS_CONTEXT");
    roleIds.add(roleId);
    if (!role) throw new Error("INVALID_ACCESS_CONTEXT");
    permissions |= role.permissions;
    if (higher(role, highest, guildId)) highest = role;
  }
  return { highest, permissions, roleIds: [...roleIds] };
}

export function samePermissionSubject(a: PermissionSubject, b: PermissionSubject): boolean {
  return a.permissions === b.permissions && a.roleIds.length === b.roleIds.length &&
    [...a.roleIds].sort().join(",") === [...b.roleIds].sort().join(",");
}

// This is a read-only hierarchy assessment, never authorization for a mutation.
export async function inspectMemberAccess(
  rest: REST, guildId: string, actorId: string, targetId: string, botId: string, signal: AbortSignal,
  timeoutExempt?: (roleIds: readonly string[], target: unknown) => boolean,
  checkSubjects?: (target: PermissionSubject, bot: PermissionSubject, rawTarget: unknown) => void,
): Promise<Access> {
  if (![guildId, actorId, targetId, botId].every(snowflake)) throw new Error("INVALID_ACCESS_CONTEXT");
  signal.throwIfAborted();
  const [guild, rawRoles, rawActor] = await Promise.all([
    rest.get(Routes.guild(guildId), { signal }),
    rest.get(Routes.guildRoles(guildId), { signal }),
    rest.get(Routes.guildMember(guildId, actorId), { signal }),
  ]);
  if (!record(guild) || guild.id !== guildId || !snowflake(guild.owner_id)) {
    throw new Error("INVALID_ACCESS_CONTEXT");
  }
  const ownerId = guild.owner_id;
  const roles = rolesFrom(rawRoles, guildId);
  const actor = memberFrom(rawActor, actorId, guildId, roles);
  const tier = actorId === ownerId ? "OWNER" :
    (actor.permissions & PermissionFlagsBits.Administrator) !== 0n ? "ADMIN" :
    (actor.permissions & PermissionFlagsBits.ManageGuild) !== 0n ? "MANAGER" : "DENIED";
  if (tier === "DENIED") return { tier };
  if (targetId === ownerId || targetId === actorId || targetId === botId) {
    return { tier, hierarchy: "BLOCKED", ...(timeoutExempt ? { timeout: "HIERARCHY" as const } : {}) };
  }
  signal.throwIfAborted();
  const [rawTarget, rawBot] = await Promise.all([
    rest.get(Routes.guildMember(guildId, targetId), { signal }),
    rest.get(Routes.guildMember(guildId, botId), { signal }),
  ]);
  signal.throwIfAborted();
  const target = memberFrom(rawTarget, targetId, guildId, roles);
  const bot = memberFrom(rawBot, botId, guildId, roles);
  const belowActor = tier === "OWNER" || higher(actor.highest, target.highest, guildId);
  const hierarchy = belowActor && higher(bot.highest, target.highest, guildId) ? "BELOW" : "BLOCKED";
  if (checkSubjects && tier === "OWNER" && hierarchy === "BELOW") {
    checkSubjects(target, bot, rawTarget);
  }
  if (!timeoutExempt) return { tier, hierarchy };
  const moderate = PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.Administrator;
  let timeout: TimeoutCheck;
  if (hierarchy === "BLOCKED") timeout = "HIERARCHY";
  else if (tier !== "OWNER" && (actor.permissions & moderate) === 0n) timeout = "CALLER_PERMISSION";
  else if ((bot.permissions & moderate) === 0n) timeout = "BOT_PERMISSION";
  else if ((target.permissions & PermissionFlagsBits.Administrator) !== 0n) timeout = "TARGET_ADMIN";
  else if (timeoutExempt(target.roleIds, rawTarget)) timeout = "TRUSTED";
  else timeout = "PREREQUISITES_MET";
  return { tier, hierarchy, timeout };
}

export async function isGuildOwner(rest: REST, guildId: string, actorId: string, signal: AbortSignal): Promise<boolean> {
  if (!snowflake(guildId) || !snowflake(actorId)) throw new Error("INVALID_ACCESS_CONTEXT");
  signal.throwIfAborted();
  const guild = await rest.get(Routes.guild(guildId), { signal });
  signal.throwIfAborted();
  if (!record(guild) || guild.id !== guildId || !snowflake(guild.owner_id)) {
    throw new Error("INVALID_ACCESS_CONTEXT");
  }
  return guild.owner_id === actorId;
}

export async function verifyExemptionTarget(
  rest: REST, guildId: string, kind: ExemptionKind, id: string, signal: AbortSignal,
): Promise<void> {
  if (!snowflake(guildId) || !snowflake(id) || (kind === "role" && id === guildId)) {
    throw new Error("INVALID_ACCESS_CONTEXT");
  }
  signal.throwIfAborted();
  const route = kind === "member" ? Routes.guildMember(guildId, id) :
    kind === "role" ? Routes.guildRole(guildId, id) :
    kind === "channel" ? Routes.channel(id) : null;
  if (!route) throw new Error("INVALID_ACCESS_CONTEXT");
  const target = await rest.get(route, { signal });
  signal.throwIfAborted();
  if (!record(target)) throw new Error("INVALID_ACCESS_CONTEXT");
  if (kind === "member") {
    if (!record(target.user) || target.user.id !== id) throw new Error("INVALID_ACCESS_CONTEXT");
  } else if (target.id !== id || (kind === "channel" &&
      (target.guild_id !== guildId || typeof target.type !== "number" ||
       ![0, 5, 10, 11, 12, 15, 16].includes(target.type)))) {
    throw new Error("INVALID_ACCESS_CONTEXT");
  }
}
