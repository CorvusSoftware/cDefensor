import { DiscordAPIError, Routes } from "discord.js";
import type { REST } from "discord.js";
import type { openStorage } from "../persistence/storage.js";
import type { TimeoutAction } from "../persistence/manual-timeouts.js";
import { inspectMemberAccess, isGuildOwner, samePermissionSubject, type PermissionSubject } from "../permissions/access.js";
import { discordTimestamp } from "../discord/timestamp.js";
import { isSnowflake } from "../identifiers.js";

type Storage = ReturnType<typeof openStorage>;
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function snapshot(value: unknown, memberId: string, joinedAt: string) {
  if (!record(value) || !record(value.user) || value.user.id !== memberId || (value.user.bot !== undefined && value.user.bot !== false) ||
      discordTimestamp(value.joined_at) !== joinedAt || !Array.isArray(value.roles) ||
      value.roles.length > 250 || !value.roles.every(isSnowflake)) throw new Error("TIMEOUT_CONTEXT_CHANGED");
  const until = value.communication_disabled_until === null ? null : discordTimestamp(value.communication_disabled_until);
  return { until, roles: [...value.roles].sort().join(",") };
}

export async function inspectTimeoutTarget(rest: REST, storage: Storage, guildId: string,
  actor: string, bot: string, memberId: string, joinedAt: string, signal: AbortSignal) {
  if (!await isGuildOwner(rest, guildId, actor, signal)) throw new Error("TIMEOUT_DENIED");
  const exempt = (roles: readonly string[]) => storage.hasExemption(guildId, "member", memberId) ||
    roles.some(id => storage.hasExemption(guildId, "role", id));
  async function inspect() {
    let subjects: { target: PermissionSubject; client: PermissionSubject; until: string | null } | undefined;
    const access = await inspectMemberAccess(rest, guildId, actor, memberId, bot, signal, exempt,
      (target, client, raw) => {
        subjects = { target, client, until: snapshot(raw, memberId, joinedAt).until };
      });
    if (access.tier !== "OWNER" || access.timeout !== "PREREQUISITES_MET" || !subjects) {
      throw new Error("TIMEOUT_DENIED");
    }
    return subjects;
  }
  const first = await inspect();
  const second = await inspect();
  if (!samePermissionSubject(first.target, second.target) || !samePermissionSubject(first.client, second.client) ||
      first.until !== second.until || !await isGuildOwner(rest, guildId, actor, signal)) {
    throw new Error("TIMEOUT_CONTEXT_CHANGED");
  }
  const latest = snapshot(await rest.get(Routes.guildMember(guildId, memberId), { signal }), memberId, joinedAt);
  signal.throwIfAborted();
  if (latest.roles !== [...second.target.roleIds].sort().join(",") || latest.until !== second.until ||
      exempt(second.target.roleIds) ||
      (latest.until !== null && Date.parse(latest.until) > Date.now())) throw new Error("TIMEOUT_CONTEXT_CHANGED");
  return latest.until;
}

export async function executeManualTimeout(rest: REST, storage: Storage, row: TimeoutAction,
  actor: string, bot: string, signal: AbortSignal, current: () => boolean) {
  if (row.status !== "pending") return row;
  if (actor !== row.prepared_by) throw new Error("TIMEOUT_DENIED");
  const prior = await inspectTimeoutTarget(rest, storage, row.guild_id, actor, bot, row.member_id, row.joined_at, signal);
  signal.throwIfAborted();
  if (!current() || prior !== row.previous_until) throw new Error("TIMEOUT_CONTEXT_CHANGED");
  // Unknown is committed before the only PATCH. Never replay it after restart.
  const claimed = storage.claimManualTimeout(row.guild_id, row.action_id, actor, Date.now());
  let result: unknown;
  try {
    result = await rest.patch(Routes.guildMember(row.guild_id, row.member_id), {
      signal, body: { communication_disabled_until: claimed.requested_until },
      reason: "Owner-confirmed security review " + row.action_id,
    });
  } catch (error) {
    if (error instanceof DiscordAPIError && [400, 401, 403, 404].includes(error.status)) {
      return storage.finishManualTimeout(row.guild_id, row.action_id, "failed", "REJECTED", actor);
    }
    return claimed;
  }
  try {
    if (snapshot(result, row.member_id, row.joined_at).until !== claimed.requested_until) return claimed;
  } catch { return claimed; }
  return storage.finishManualTimeout(row.guild_id, row.action_id, "succeeded", "MATCHED", actor);
}

export async function compareManualTimeout(rest: REST, row: TimeoutAction, signal: AbortSignal) {
  if (row.status !== "unknown" || row.requested_until === null ||
      discordTimestamp(row.requested_until) !== row.requested_until ||
      (row.previous_until !== null && discordTimestamp(row.previous_until) !== row.previous_until)) {
    throw new Error("TIMEOUT_UNAVAILABLE");
  }
  const route = Routes.guildMember(row.guild_id, row.member_id);
  const read = async () => snapshot(await rest.get(route, { signal }), row.member_id, row.joined_at);
  const first = await read();
  signal.throwIfAborted();
  const second = await read();
  signal.throwIfAborted();
  if (first.until !== second.until || first.roles !== second.roles) throw new Error("TIMEOUT_CONTEXT_CHANGED");
  if (second.until === row.requested_until) return "requested" as const;
  if (second.until === row.previous_until) return "previous" as const;
  return second.until === null ? "absent" as const : "different" as const;
}

export async function reconcileManualTimeout(rest: REST, storage: Storage, row: TimeoutAction,
  actor: string, signal: AbortSignal, current: () => boolean) {
  if (row.status !== "unknown" || row.requested_until === null) return row;
  const requested = Date.parse(row.requested_until);
  let matched = false;
  try {
    const raw = await rest.get(Routes.guildMember(row.guild_id, row.member_id), { signal });
    // A verified rejoin is not evidence that the earlier mutation took effect.
    if (!record(raw) || !record(raw.user) || raw.user.id !== row.member_id) throw new Error("TIMEOUT_CONTEXT_CHANGED");
    const joined = discordTimestamp(raw.joined_at);
    if (joined === row.joined_at) matched = snapshot(raw, row.member_id, row.joined_at).until === row.requested_until;
  } catch (error) {
    if (!(error instanceof DiscordAPIError && error.status === 404)) throw error;
  }
  if (!await isGuildOwner(rest, row.guild_id, actor, signal)) throw new Error("TIMEOUT_DENIED");
  signal.throwIfAborted();
  if (!current()) throw new Error("TIMEOUT_CONTEXT_CHANGED");
  if (!matched && Date.now() < requested + 60000) return row;
  return storage.finishManualTimeout(row.guild_id, row.action_id, "reconciled", matched ? "MATCHED" : "UNCONFIRMED", actor);
}
