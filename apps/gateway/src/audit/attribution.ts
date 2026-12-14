import { AuditLogEvent, Routes } from "discord.js";
import type { REST } from "discord.js";
import { isSnowflake } from "../identifiers.js";

const EPOCH = 1420070400000n;
const WINDOW_MS = 30_000;
const PAGE_LIMIT = 100;
// A prior repeat up to 60 seconds earlier may already have expired.
const ROLE_ATTRIBUTION_LIMIT_MS = 86_400_000 - 2 * WINDOW_MS;
type Attribution = { status: "matched"; actor_id: string } |
  { status: "uncertain" | "self" | "not_applicable" | "too_early" };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// One bounded REST query, no persistent actor data and no authority to sanction.
export async function inspectBotAddition(
  rest: REST, guildId: string, source: { member_id: string; occurred_at: string; is_bot: boolean },
  botId: string, signal: AbortSignal, now = Date.now(),
): Promise<Attribution> {
  signal.throwIfAborted();
  const joined = Date.parse(source.occurred_at);
  if (!isSnowflake(guildId) || !isSnowflake(source.member_id) || !isSnowflake(botId) ||
      typeof source.is_bot !== "boolean" || !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(joined) || new Date(joined).toISOString() !== source.occurred_at ||
      BigInt(joined) < EPOCH + BigInt(WINDOW_MS) || now - joined >= 86_400_000) {
    throw new Error("INVALID_AUDIT_CONTEXT");
  }
  if (!source.is_bot) return { status: "not_applicable" };
  // Allow the search window to close plus a small publication grace period.
  if (now < joined + 2 * WINDOW_MS) return { status: "too_early" };
  return inspectAuditMatch(rest, guildId, source.member_id, joined, AuditLogEvent.BotAdd, botId, signal, () => true);
}

function mask(value: unknown): value is string {
  return value === "0" || isSnowflake(value);
}

export async function inspectRoleUpdate(rest: REST, guildId: string,
  source: { role_id: string; observed_ms: number; before_mask: string; after_mask: string; repeated: boolean },
  botId: string, signal: AbortSignal, now = Date.now()): Promise<Attribution> {
  signal.throwIfAborted();
  const observed = source.observed_ms;
  if (!isSnowflake(guildId) || !isSnowflake(source.role_id) || !isSnowflake(botId) ||
      !mask(source.before_mask) || !mask(source.after_mask) || source.before_mask === source.after_mask ||
      typeof source.repeated !== "boolean" || !Number.isSafeInteger(now) || !Number.isSafeInteger(observed) ||
      BigInt(observed) < EPOCH + BigInt(WINDOW_MS) || now - observed >= 86_400_000 || observed > now) {
    throw new Error("INVALID_AUDIT_CONTEXT");
  }
  if (now < observed + 2 * WINDOW_MS) return { status: "too_early" };
  if (source.repeated || now - observed >= ROLE_ATTRIBUTION_LIMIT_MS) return { status: "uncertain" };
  return inspectAuditMatch(rest, guildId, source.role_id, observed, AuditLogEvent.RoleUpdate, botId, signal, entry => {
    if (!Array.isArray(entry.changes) || entry.changes.length < 1 || entry.changes.length > 64) return null;
    let found = false;
    let matches = false;
    const keys = new Set<string>();
    for (const change of entry.changes as unknown[]) {
      if (!record(change) || typeof change.key !== "string" || change.key.length > 128 ||
          keys.has(change.key)) return null;
      keys.add(change.key);
      if (change.key !== "permissions") continue;
      if (!mask(change.old_value) || !mask(change.new_value) || change.old_value === change.new_value) return null;
      found = true;
      matches = change.old_value === source.before_mask && change.new_value === source.after_mask;
    }
    // A missing permissions change cannot prove that the audit entry is unrelated.
    return found ? matches : null;
  });
}

export async function inspectMemberRoleUpdate(rest: REST, guildId: string,
  source: { member_id: string; role_id: string; joined_ms: number; observed_ms: number;
    direction: "add" | "remove"; repeated: boolean },
  botId: string, signal: AbortSignal, now = Date.now()): Promise<Attribution> {
  signal.throwIfAborted();
  const observed = source.observed_ms;
  if (![guildId, source.member_id, source.role_id, botId].every(isSnowflake) ||
      source.role_id === guildId || (source.direction !== "add" && source.direction !== "remove") ||
      typeof source.repeated !== "boolean" || !Number.isSafeInteger(source.joined_ms) ||
      source.joined_ms < 0 || source.joined_ms > observed ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(observed) ||
      BigInt(observed) < EPOCH + BigInt(WINDOW_MS) || now - observed >= 86_400_000 || observed > now) {
    throw new Error("INVALID_AUDIT_CONTEXT");
  }
  if (now < observed + 2 * WINDOW_MS) return { status: "too_early" };
  if (source.repeated || now - observed >= ROLE_ATTRIBUTION_LIMIT_MS) return { status: "uncertain" };
  return inspectAuditMatch(rest, guildId, source.member_id, observed, AuditLogEvent.MemberRoleUpdate, botId, signal, entry => {
    if (!Array.isArray(entry.changes) || entry.changes.length !== 1) return null;
    const change: unknown = entry.changes[0];
    if (!record(change) || (change.key !== "$add" && change.key !== "$remove") ||
        change.old_value !== undefined || !Array.isArray(change.new_value) || change.new_value.length !== 1) return null;
    const role: unknown = change.new_value[0];
    if (!record(role) || !isSnowflake(role.id) || role.id === guildId) return null;
    if (role.id !== source.role_id || change.key !== "$" + source.direction) return false;
    // An integration-mediated update does not establish a human actor.
    if (entry.options !== undefined && entry.options !== null &&
        (!record(entry.options) || entry.options.integration_type !== undefined)) return null;
    if (!isSnowflake(entry.id)) return null;
    const entryTime = Number((BigInt(entry.id) >> 22n) + EPOCH);
    return entryTime >= source.joined_ms ? true : null;
  });
}

async function inspectAuditMatch(rest: REST, guildId: string, targetId: string, observed: number,
  action: AuditLogEvent, botId: string, signal: AbortSignal,
  changes: (entry: Record<string, unknown>) => boolean | null): Promise<Attribution> {
  const upper = observed + WINDOW_MS;
  const before = ((BigInt(upper + 1) - EPOCH) << 22n).toString();
  if (!isSnowflake(before)) throw new Error("INVALID_AUDIT_CONTEXT");
  const raw = await rest.get(Routes.guildAuditLog(guildId), {
    signal,
    query: new URLSearchParams({ action_type: String(action), before, limit: String(PAGE_LIMIT) }),
  });
  signal.throwIfAborted();
  if (!record(raw) || !Array.isArray(raw.audit_log_entries) || raw.audit_log_entries.length > PAGE_LIMIT) {
    return { status: "uncertain" };
  }
  const full = raw.audit_log_entries.length === PAGE_LIMIT;
  let previous = BigInt(before);
  const seen = new Set<string>();
  let actor: string | undefined;
  for (const entry of raw.audit_log_entries as unknown[]) {
    if (!record(entry) || !isSnowflake(entry.id) || entry.action_type !== action ||
        seen.has(entry.id)) return { status: "uncertain" };
    seen.add(entry.id);
    const id = BigInt(entry.id);
    if (full && id >= previous) return { status: "uncertain" };
    previous = id;
    const time = Number((id >> 22n) + EPOCH);
    if (time > upper) return { status: "uncertain" };
    if (time < observed - WINDOW_MS) continue;
    if (!isSnowflake(entry.target_id)) return { status: "uncertain" };
    if (entry.target_id !== targetId) continue;
    const match = changes(entry);
    if (match === null) return { status: "uncertain" };
    if (!match) continue;
    if (actor !== undefined || !isSnowflake(entry.user_id)) return { status: "uncertain" };
    actor = entry.user_id;
  }
  // A full page may omit more entries at the same millisecond as its last ID.
  if (!actor || (full && (previous >> 22n) + EPOCH >= BigInt(observed - WINDOW_MS))) {
    return { status: "uncertain" };
  }
  return actor === botId ? { status: "self" } : { status: "matched", actor_id: actor };
}
