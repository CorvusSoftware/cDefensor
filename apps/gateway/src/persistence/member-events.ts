import type { DatabaseSync } from "node:sqlite";
import type { normalizeMemberJoined } from "../discord/member-joined.js";
import { isSnowflake } from "../identifiers.js";

const RETENTION_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Only the gateway owns this database and calls this journal synchronously.
export function memberEventJournal(
  db: DatabaseSync,
  getPolicy: (guildId: string) => { raid_mode: "disabled" | "observe"; policy_revision: number },
) {
  const prune = db.prepare("DELETE FROM member_events WHERE occurred_at <= ?");
  const find = db.prepare("SELECT event_id, is_bot FROM member_events WHERE guild_id = ? AND member_id = ? AND occurred_at = ?");
  const insert = db.prepare(`
    INSERT INTO member_events (event_id, guild_id, member_id, occurred_at, is_bot, policy_revision)
    SELECT ?, ?, ?, ?, ?, ?
    WHERE (SELECT count(*) FROM member_events WHERE guild_id = ?) < 10000
      AND (SELECT count(*) FROM member_events) < 100000
  `);
  function cutoff(now: number): string {
    if (!Number.isSafeInteger(now) || now < RETENTION_MS) throw new Error("INVALID_EVENT_CLOCK");
    return new Date(now - RETENTION_MS).toISOString();
  }
  function purgeMemberEvents(now = Date.now()): void {
    prune.run(cutoff(now));
  }
  function recordMemberJoined(event: ReturnType<typeof normalizeMemberJoined>, now = Date.now()) {
    const earliest = cutoff(now);
    const timestamp = Date.parse(event.occurred_at);
    if (event.schema_version !== 1 || event.kind !== "member_joined" ||
        typeof event.event_id !== "string" || event.event_id.length !== 36 || !UUID.test(event.event_id) ||
        !isSnowflake(event.guild_id) || !isSnowflake(event.member_id) || typeof event.is_bot !== "boolean" ||
        typeof event.occurred_at !== "string" || event.occurred_at.length !== 24 ||
        !Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== event.occurred_at) {
      throw new Error("INVALID_MEMBER_EVENT");
    }
    const policy = getPolicy(event.guild_id);
    if (policy.raid_mode === "disabled") return { status: "disabled" as const };
    if (event.occurred_at <= earliest || timestamp > now + 60_000) return { status: "outside_window" as const };
    const previous = find.get(event.guild_id, event.member_id, event.occurred_at);
    if (previous) {
      if (typeof previous.event_id !== "string" || previous.is_bot !== Number(event.is_bot)) {
        throw new Error("MEMBER_EVENT_CONFLICT");
      }
      return { status: "duplicate" as const, event_id: previous.event_id };
    }
    const result = insert.run(event.event_id, event.guild_id, event.member_id, event.occurred_at,
      Number(event.is_bot), policy.policy_revision, event.guild_id);
    if (result.changes !== 1) throw new Error("MEMBER_EVENT_JOURNAL_FULL");
    return { status: "recorded" as const, event_id: event.event_id };
  }
  purgeMemberEvents();
  return { recordMemberJoined, purgeMemberEvents };
}
