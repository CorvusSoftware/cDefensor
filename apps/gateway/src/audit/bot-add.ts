import { AuditLogEvent, Routes } from "discord.js";
import type { REST } from "discord.js";
import { isSnowflake } from "../identifiers.js";

const EPOCH = 1420070400000n;
const WINDOW_MS = 30_000;
const PAGE_LIMIT = 100;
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
  const upper = joined + WINDOW_MS;
  const before = ((BigInt(upper + 1) - EPOCH) << 22n).toString();
  if (!isSnowflake(before)) throw new Error("INVALID_AUDIT_CONTEXT");
  const raw = await rest.get(Routes.guildAuditLog(guildId), {
    signal,
    query: new URLSearchParams({ action_type: String(AuditLogEvent.BotAdd), before, limit: String(PAGE_LIMIT) }),
  });
  signal.throwIfAborted();
  if (!record(raw) || !Array.isArray(raw.audit_log_entries) || raw.audit_log_entries.length >= PAGE_LIMIT) {
    return { status: "uncertain" };
  }
  const seen = new Set<string>();
  let actor: string | undefined;
  for (const entry of raw.audit_log_entries as unknown[]) {
    if (!record(entry) || !isSnowflake(entry.id) || entry.action_type !== AuditLogEvent.BotAdd ||
        seen.has(entry.id)) return { status: "uncertain" };
    seen.add(entry.id);
    const time = Number((BigInt(entry.id) >> 22n) + EPOCH);
    if (time > upper) return { status: "uncertain" };
    if (time < joined - WINDOW_MS) continue;
    if (!isSnowflake(entry.target_id)) return { status: "uncertain" };
    if (entry.target_id !== source.member_id) continue;
    if (actor !== undefined || !isSnowflake(entry.user_id)) return { status: "uncertain" };
    actor = entry.user_id;
  }
  if (!actor) return { status: "uncertain" };
  return actor === botId ? { status: "self" } : { status: "matched", actor_id: actor };
}
