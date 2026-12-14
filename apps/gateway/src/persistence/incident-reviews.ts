import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isSnowflake, isUuidV4 } from "../identifiers.js";

const RETENTION_MS = 86400000;

// A review is a local acknowledgement, not a Discord moderation action.
export function incidentReviews(db: DatabaseSync) {
  const list = db.prepare(`
    SELECT o.incident_id, o.decided_at, o.observed_members, o.join_threshold, o.window_seconds,
      o.reason_code, o.severity, r.action_id, r.status
    FROM member_observations o JOIN member_events e USING (event_id)
    LEFT JOIN incident_reviews r USING (incident_id)
    WHERE e.guild_id = ? AND e.occurred_at > ? AND o.decided_at <= ?
    ORDER BY CASE WHEN r.status IS NULL OR r.status = 'pending' THEN 0 ELSE 1 END,
      CASE o.severity WHEN 'elevated' THEN 0 WHEN 'moderate' THEN 1 ELSE 2 END,
      o.decided_at DESC, o.incident_id DESC LIMIT 5
  `);
  const source = db.prepare(`
    SELECT e.member_id, e.occurred_at, e.is_bot FROM member_observations o JOIN member_events e USING (event_id)
    WHERE e.guild_id = ? AND o.incident_id = ? AND e.occurred_at > ? AND o.decided_at <= ?
  `);
  const byIncident = db.prepare(`
    SELECT r.action_id, r.status FROM incident_reviews r
    JOIN member_observations o USING (incident_id) JOIN member_events e USING (event_id)
    WHERE e.guild_id = ? AND o.incident_id = ? AND e.occurred_at > ? AND o.decided_at <= ?
  `);
  const byAction = db.prepare(`
    SELECT r.action_id, r.status FROM incident_reviews r
    JOIN member_observations o USING (incident_id) JOIN member_events e USING (event_id)
    WHERE e.guild_id = ? AND r.action_id = ? AND e.occurred_at > ? AND o.decided_at <= ?
  `);
  const reserve = db.prepare(`
    INSERT INTO incident_reviews (action_id, incident_id, prepared_by, created_at, status)
    SELECT ?, o.incident_id, ?, ?, 'pending'
    FROM member_observations o JOIN member_events e USING (event_id)
    WHERE e.guild_id = ? AND o.incident_id = ? AND e.occurred_at > ? AND o.decided_at <= ?
    ON CONFLICT(incident_id) DO NOTHING
  `);
  const resolve = db.prepare(`
    UPDATE incident_reviews SET status = ?, resolved_by = ?, resolved_at = ?
    WHERE action_id = ? AND status = 'pending' AND created_at <= ?
      AND incident_id IN (
        SELECT o.incident_id FROM member_observations o JOIN member_events e USING (event_id)
        WHERE e.guild_id = ? AND e.occurred_at > ? AND o.decided_at <= ?
      )
  `);
  function clock(now: number) {
    if (!Number.isSafeInteger(now) || now < RETENTION_MS) throw new Error("INVALID_REVIEW_CLOCK");
    return { start: new Date(now - RETENTION_MS).toISOString(), end: new Date(now).toISOString() };
  }
  function validate(guildId: string, actorId: string, id: string): void {
    if (!isSnowflake(guildId) || !isSnowflake(actorId) || !isUuidV4(id)) {
      throw new Error("INVALID_REVIEW_CONTEXT");
    }
  }
  function result(row: Record<string, unknown> | undefined): {
    action_id: string; status: "pending" | "succeeded" | "cancelled";
  } {
    if (!row || !isUuidV4(row.action_id) ||
        (row.status !== "pending" && row.status !== "succeeded" && row.status !== "cancelled")) {
      throw new Error("REVIEW_UNAVAILABLE");
    }
    return { action_id: row.action_id, status: row.status };
  }
  return {
    getIncidentSource(guildId: string, incidentId: string, now = Date.now()) {
      if (!isSnowflake(guildId) || !isUuidV4(incidentId)) throw new Error("INVALID_REVIEW_CONTEXT");
      const { start, end } = clock(now);
      const row = source.get(guildId, incidentId, start, end);
      if (!row || !isSnowflake(row.member_id) || typeof row.occurred_at !== "string" ||
          (row.is_bot !== 0 && row.is_bot !== 1)) throw new Error("REVIEW_UNAVAILABLE");
      return { member_id: row.member_id, occurred_at: row.occurred_at, is_bot: row.is_bot === 1 };
    },
    listIncidentReviews(guildId: string, now = Date.now()) {
      if (!isSnowflake(guildId)) throw new Error("INVALID_REVIEW_CONTEXT");
      const { start, end } = clock(now);
      return list.all(guildId, start, end).map((row) => {
        if (!isUuidV4(row.incident_id) || typeof row.decided_at !== "string" ||
            typeof row.observed_members !== "number" || !Number.isSafeInteger(row.observed_members) ||
            row.observed_members < 2 || row.observed_members > 10000 || row.join_threshold !== row.observed_members ||
            typeof row.window_seconds !== "number" || !Number.isSafeInteger(row.window_seconds) ||
            row.window_seconds < 1 || row.window_seconds > 3600 || row.reason_code !== "RAID_THRESHOLD_EXCEEDED" ||
            (row.severity !== "unclassified" && row.severity !== "moderate" && row.severity !== "elevated")) {
          throw new Error("REVIEW_UNAVAILABLE");
        }
        return { incident_id: row.incident_id, decided_at: row.decided_at,
          observed_members: row.observed_members, join_threshold: row.join_threshold, window_seconds: row.window_seconds,
          reason_code: "RAID_THRESHOLD_EXCEEDED" as const,
          severity: row.severity === "elevated" ? "elevated" as const : row.severity === "moderate" ? "moderate" as const : "unclassified" as const,
          review: row.action_id === null ? null : result(row) };
      });
    },
    prepareIncidentReview(guildId: string, incidentId: string, actorId: string, now = Date.now()) {
      validate(guildId, actorId, incidentId);
      const { start, end } = clock(now);
      reserve.run(randomUUID(), actorId, end, guildId, incidentId, start, end);
      return result(byIncident.get(guildId, incidentId, start, end));
    },
    resolveIncidentReview(guildId: string, actionId: string, actorId: string,
      status: "succeeded" | "cancelled", now = Date.now()) {
      validate(guildId, actorId, actionId);
      if (status !== "succeeded" && status !== "cancelled") throw new Error("INVALID_REVIEW_CONTEXT");
      const { start, end } = clock(now);
      resolve.run(status, actorId, end, actionId, end, guildId, start, end);
      const review = result(byAction.get(guildId, actionId, start, end));
      if (review.status !== status) throw new Error("REVIEW_STATE_CONFLICT");
      return review;
    },
  };
}
