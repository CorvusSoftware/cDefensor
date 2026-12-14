import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { normalizeMemberJoined } from "../discord/member-joined.js";
import { isSnowflake, isUuidV4 } from "../identifiers.js";
import type { Guard } from "../orchestration/guard.js";

type MemberEvent = ReturnType<typeof normalizeMemberJoined>;
type ReviewGuard = Pick<Guard, "proposeRaidReview" | "classifyRaidReview">;
const BATCH_SIZE = 16;
const GUILD_CAPACITY = 10000;
const PURGE_BATCH_SIZE = 256;
const RETENTION_MS = 24 * 60 * 60 * 1000;

// Only the gateway owns this database and calls this journal synchronously.
export function memberEventJournal(
  db: DatabaseSync,
  getPolicy: (guildId: string) => { raid_mode: "disabled" | "observe"; policy_revision: number; join_threshold: number; window_seconds: number },
  inspectBotPolicy: (guildId: string, botId: string) => "not_evaluated" | "listed" | "unlisted",
) {
  const prune = db.prepare("DELETE FROM member_events WHERE occurred_at <= ?");
  const pruneBatch = db.prepare(`
    DELETE FROM member_events WHERE rowid IN (
      SELECT rowid FROM member_events WHERE occurred_at <= ? ORDER BY occurred_at, rowid LIMIT ?
    )
  `);
  const guildCount = db.prepare("SELECT count(*) AS n FROM member_events WHERE guild_id = ?");
  const pruneGuildBatch = db.prepare(`
    DELETE FROM member_events WHERE rowid IN (
      SELECT rowid FROM member_events WHERE guild_id = ? AND occurred_at <= ? LIMIT ?
    )
  `);
  const find = db.prepare("SELECT event_id, is_bot FROM member_events WHERE guild_id = ? AND member_id = ? AND occurred_at = ?");
  const insert = db.prepare(`
    INSERT INTO member_events (event_id, guild_id, member_id, occurred_at, is_bot, policy_revision)
    SELECT ?, ?, ?, ?, ?, ?
    WHERE (SELECT count(*) FROM member_events WHERE guild_id = ?) < ?
      AND (SELECT count(*) FROM member_events) < 100000
  `);
  const defer = db.prepare("INSERT INTO deferred_member_observations (event_id, due_at) VALUES (?, ?)");
  const due = db.prepare(`
    SELECT e.event_id, e.guild_id, e.member_id, e.occurred_at, e.is_bot, e.policy_revision
    FROM deferred_member_observations d JOIN member_events e USING (event_id)
    WHERE d.due_at <= ? ORDER BY d.due_at, d.event_id LIMIT ?
  `);
  const consume = db.prepare("DELETE FROM deferred_member_observations WHERE event_id = ?");
  // A deferred arrival must not enter the before-count until its own evaluation.
  const evidence = db.prepare(`
    SELECT count(DISTINCT CASE WHEN event_id <> ? THEN member_id END) AS before_count,
           count(DISTINCT member_id) AS after_count
    FROM member_events
    WHERE guild_id = ? AND policy_revision = ? AND occurred_at > ? AND occurred_at <= ?
      AND NOT EXISTS (SELECT 1 FROM deferred_member_observations d WHERE d.event_id = member_events.event_id)
  `);
  const observe = db.prepare(`
    INSERT INTO member_observations
      (incident_id, decision_id, event_id, decided_at, recommendation, reason_code,
       observed_members, join_threshold, window_seconds, severity, bot_policy_status)
    VALUES (?, ?, ?, ?, 'review', ?, ?, ?, ?, ?, ?)
  `);
  function cutoff(now: number): string {
    if (!Number.isSafeInteger(now) || now < RETENTION_MS) throw new Error("INVALID_EVENT_CLOCK");
    return new Date(now - RETENTION_MS).toISOString();
  }
  function purgeMemberEvents(now = Date.now()): void {
    prune.run(cutoff(now));
  }
  function insertMemberJoined(event: MemberEvent, now = Date.now()) {
    const earliest = cutoff(now);
    const timestamp = Date.parse(event.occurred_at);
    if (event.schema_version !== 1 || event.kind !== "member_joined" ||
        !isUuidV4(event.event_id) ||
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
    const write = () => insert.run(event.event_id, event.guild_id, event.member_id, event.occurred_at,
      Number(event.is_bot), policy.policy_revision, event.guild_id, GUILD_CAPACITY);
    if (write().changes !== 1) {
      // Only a local deletion can free a slot when both limits are reached.
      const removed = guildCount.get(event.guild_id)?.n === GUILD_CAPACITY
        ? pruneGuildBatch.run(event.guild_id, earliest, PURGE_BATCH_SIZE)
        : pruneBatch.run(earliest, PURGE_BATCH_SIZE);
      if (removed.changes === 0 || write().changes !== 1) throw new Error("MEMBER_EVENT_JOURNAL_FULL");
    }
    if (timestamp > now) defer.run(event.event_id, event.occurred_at);
    return { status: "recorded" as const, event_id: event.event_id };
  }
  function evaluate(event: Pick<MemberEvent, "guild_id" | "member_id" | "occurred_at" | "is_bot"> & { event_id: string },
    policy: ReturnType<typeof getPolicy>, guard: ReviewGuard, now: number) {
    const end = new Date(now).toISOString();
    const start = new Date(now - policy.window_seconds * 1000).toISOString();
    if (event.occurred_at <= start || event.occurred_at > end) return;
    const counts = evidence.get(event.event_id, event.guild_id, policy.policy_revision, start, end);
    if (!counts || typeof counts.before_count !== "number" || typeof counts.after_count !== "number") {
      throw new Error("INVALID_RAID_EVIDENCE");
    }
    const review = guard.proposeRaidReview(counts.before_count, counts.after_count, policy.join_threshold);
    if (typeof review !== "boolean") throw new Error("INVALID_GUARD_RESPONSE");
    const severity = review ? guard.classifyRaidReview(counts.after_count, policy.join_threshold, policy.window_seconds) : null;
    if (review && severity !== "moderate" && severity !== "elevated") throw new Error("INVALID_GUARD_RESPONSE");
    const botStatus = event.is_bot ? inspectBotPolicy(event.guild_id, event.member_id) : "not_evaluated";
    const current = getPolicy(event.guild_id);
    if (current.raid_mode !== "observe" || current.policy_revision !== policy.policy_revision) {
      throw new Error("STALE_MEMBER_POLICY");
    }
    // A bot arrival is a factual observation, not an unauthorized-bot finding.
    // Preserve one incident per event; a crossing takes precedence.
    if (review || event.is_bot) {
      observe.run(randomUUID(), randomUUID(), event.event_id, end,
        review ? "RAID_THRESHOLD_EXCEEDED" : "BOT_ARRIVAL_OBSERVED",
        counts.after_count, policy.join_threshold, policy.window_seconds,
        review ? severity : "unclassified", botStatus);
    }
  }
  function record(event: MemberEvent, now: number, guard?: ReviewGuard) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = insertMemberJoined(event, now);
      if (guard && result.status === "recorded") evaluate(event, getPolicy(event.guild_id), guard, now);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function processDueMemberObservations(guard: ReviewGuard, now = Date.now()) {
    cutoff(now);
    const rows = due.all(new Date(now).toISOString(), BATCH_SIZE);
    if (!rows.length) return false;
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of rows) {
        if (!isUuidV4(row.event_id) || !isSnowflake(row.guild_id) || !isSnowflake(row.member_id) ||
            typeof row.occurred_at !== "string" || (row.is_bot !== 0 && row.is_bot !== 1)) {
          throw new Error("INVALID_MEMBER_EVENT");
        }
        const policy = getPolicy(row.guild_id);
        consume.run(row.event_id);
        if (policy.raid_mode !== "observe" || policy.policy_revision !== row.policy_revision) continue;
        evaluate({ event_id: row.event_id, guild_id: row.guild_id, member_id: row.member_id,
          occurred_at: row.occurred_at, is_bot: row.is_bot === 1 }, policy, guard, now);
      }
      db.exec("COMMIT");
      return rows.length === BATCH_SIZE;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  purgeMemberEvents();
  return {
    recordMemberJoined: (event: MemberEvent, now = Date.now()) => record(event, now),
    recordMemberObservation: (event: MemberEvent, guard: ReviewGuard, now = Date.now()) =>
      record(event, now, guard),
    processDueMemberObservations, purgeMemberEvents,
    purgeMemberEventBatch(now: number): boolean {
      return pruneBatch.run(cutoff(now), PURGE_BATCH_SIZE).changes === PURGE_BATCH_SIZE;
    },
  };
}
