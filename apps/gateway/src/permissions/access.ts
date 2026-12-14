import { PermissionFlagsBits, Routes } from "discord.js";
import type { REST } from "discord.js";

const MAX_ID = 18446744073709551615n;
type Role = { id: string; position: number; permissions: bigint };
type Tier = "OWNER" | "ADMIN" | "MANAGER";
type Access = { tier: Tier; hierarchy: "BELOW" | "BLOCKED" } | { tier: "DENIED" };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function snowflake(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value) &&
    !/[^0-9]/.test(value) && BigInt(value) <= MAX_ID;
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
  for (const roleId of value.roles as unknown[]) {
    if (!snowflake(roleId)) throw new Error("INVALID_ACCESS_CONTEXT");
    const role = roles.get(roleId);
    if (!role) throw new Error("INVALID_ACCESS_CONTEXT");
    permissions |= role.permissions;
    if (higher(role, highest, guildId)) highest = role;
  }
  return { highest, permissions };
}

// This is a read-only hierarchy assessment, never authorization for a mutation.
export async function inspectMemberAccess(
  rest: REST, guildId: string, actorId: string, targetId: string, botId: string, signal: AbortSignal,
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
    return { tier, hierarchy: "BLOCKED" };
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
  return { tier, hierarchy: belowActor && higher(bot.highest, target.highest, guildId) ? "BELOW" : "BLOCKED" };
}
