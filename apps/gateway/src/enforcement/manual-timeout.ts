import { DiscordAPIError, Routes } from "discord.js";
import type { REST } from "discord.js";
import type { openStorage } from "../persistence/storage.js";
import type { TimeoutAction } from "../persistence/manual-timeouts.js";
import { inspectMemberAccess, isGuildOwner } from "../permissions/access.js";
import { isSnowflake } from "../identifiers.js";

type Storage = ReturnType<typeof openStorage>;
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function date(value: unknown): string {
  // Check the local calendar day before applying the offset. Date.parse rolls invalid days forward.
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new Error("TIMEOUT_CONTEXT_CHANGED");
  }
  return new Date(value).toISOString();
}
function snapshot(value: unknown, memberId: string, joinedAt: string) {
  if (!record(value) || !record(value.user) || value.user.id !== memberId || (value.user.bot !== undefined && value.user.bot !== false) ||
      date(value.joined_at) !== joinedAt || !Array.isArray(value.roles) ||
      value.roles.length > 250 || !value.roles.every(isSnowflake)) throw new Error("TIMEOUT_CONTEXT_CHANGED");
  const until = value.communication_disabled_until === null ? null : date(value.communication_disabled_until);
  return { until, roles: [...value.roles].sort().join(",") };
}

export async function inspectTimeoutTarget(rest: REST, storage: Storage, guildId: string,
  actor: string, bot: string, memberId: string, joinedAt: string, signal: AbortSignal) {
  if (!await isGuildOwner(rest, guildId, actor, signal)) throw new Error("TIMEOUT_DENIED");
  let inspected: ReturnType<typeof snapshot> | undefined;
  const access = await inspectMemberAccess(rest, guildId, actor, memberId, bot, signal, (roles, raw) => {
    inspected = snapshot(raw, memberId, joinedAt);
    return storage.hasExemption(guildId, "member", memberId) ||
      roles.some(id => storage.hasExemption(guildId, "role", id));
  });
  if (access.tier !== "OWNER" || access.timeout !== "PREREQUISITES_MET" || !inspected ||
      !await isGuildOwner(rest, guildId, actor, signal)) throw new Error("TIMEOUT_DENIED");
  const latest = snapshot(await rest.get(Routes.guildMember(guildId, memberId), { signal }), memberId, joinedAt);
  signal.throwIfAborted();
  if (latest.roles !== inspected.roles || latest.until !== inspected.until ||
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
      date(row.requested_until) !== row.requested_until ||
      (row.previous_until !== null && date(row.previous_until) !== row.previous_until)) {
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
    const joined = date(raw.joined_at);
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
