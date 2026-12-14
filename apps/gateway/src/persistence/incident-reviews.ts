import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isSnowflake, isUuidV4 } from "../identifiers.js";

const RETENTION_MS = 86400000;

// A review is a local acknowledgement, not a Discord moderation action.
export function incidentReviews(db: DatabaseSync) {
  // Correlate retained observations for triage only; never merge their identities.
  const list = db.prepare(`
    WITH scoped AS (
      SELECT o.incident_id, o.decided_at, o.observed_members, o.join_threshold, o.window_seconds,
        o.reason_code, o.severity, o.bot_policy_status, e.is_bot, r.action_id, r.status, e.policy_revision,
        max(300, o.window_seconds) AS group_seconds,
        (unixepoch(o.decided_at) / max(300, o.window_seconds)) * max(300, o.window_seconds) AS group_start,
        CASE WHEN r.status IS NULL OR r.status = 'pending' THEN 0 ELSE 1 END AS review_rank,
        CASE o.severity WHEN 'elevated' THEN 0 WHEN 'moderate' THEN 1 ELSE 2 END AS severity_rank
      FROM member_observations o JOIN member_events e USING (event_id)
      LEFT JOIN incident_reviews r USING (incident_id)
      WHERE e.guild_id = ? AND e.occurred_at > ? AND o.decided_at <= ?
    ), correlated AS (
      SELECT *, count(*) OVER (
        PARTITION BY policy_revision, reason_code, group_seconds, group_start
      ) AS related_count FROM scoped
    )
    SELECT * FROM correlated
    WHERE (review_rank, severity_rank) > (?, ?)
      OR ((review_rank, severity_rank) = (?, ?) AND (decided_at, incident_id) < (?, ?))
    ORDER BY review_rank, severity_rank, decided_at DESC, incident_id DESC LIMIT 6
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
  function pageIncidentReviews(guildId: string, cursor: string | null, now = Date.now()) {
    if (!isSnowflake(guildId)) throw new Error("INVALID_REVIEW_CONTEXT");
    const { start, end } = clock(now);
    let reviewRank = -1, severityRank = -1, decidedAt = end, id = "";
    if (cursor !== null) {
      if (typeof cursor !== "string" || cursor.length > 80) throw new Error("INVALID_REVIEW_CONTEXT");
      const parts = cursor.split("|");
      const [review, severity, stamp, incident] = parts;
      if (parts.length !== 4 || (review !== "0" && review !== "1") ||
          (severity !== "0" && severity !== "1" && severity !== "2") ||
          !stamp || stamp.length !== 24 || !Number.isFinite(Date.parse(stamp)) ||
          new Date(stamp).toISOString() !== stamp || stamp > end || !isUuidV4(incident)) {
        throw new Error("INVALID_REVIEW_CONTEXT");
      }
      reviewRank = Number(review); severityRank = Number(severity); decidedAt = stamp; id = incident;
    }
    const rows = list.all(guildId, start, end, reviewRank, severityRank, reviewRank, severityRank, decidedAt, id);
    const entries = rows.slice(0, 5).map((row) => {
      if (!isUuidV4(row.incident_id) || typeof row.decided_at !== "string" ||
          row.decided_at.length !== 24 || !Number.isFinite(Date.parse(row.decided_at)) ||
          new Date(row.decided_at).toISOString() !== row.decided_at ||
          typeof row.observed_members !== "number" || !Number.isSafeInteger(row.observed_members) ||
          row.observed_members < 1 || row.observed_members > 10000 ||
          typeof row.join_threshold !== "number" || !Number.isSafeInteger(row.join_threshold) ||
          row.join_threshold < 2 || row.join_threshold > 10000 ||
          typeof row.window_seconds !== "number" || !Number.isSafeInteger(row.window_seconds) ||
          row.window_seconds < 1 || row.window_seconds > 3600 ||
          (row.reason_code !== "RAID_THRESHOLD_EXCEEDED" && row.reason_code !== "BOT_ARRIVAL_OBSERVED") ||
          (row.reason_code === "RAID_THRESHOLD_EXCEEDED" && row.observed_members !== row.join_threshold) ||
          (row.reason_code === "BOT_ARRIVAL_OBSERVED" && row.severity !== "unclassified") ||
          (row.severity !== "unclassified" && row.severity !== "moderate" && row.severity !== "elevated") ||
          (row.bot_policy_status !== "not_evaluated" && row.bot_policy_status !== "listed" && row.bot_policy_status !== "unlisted") ||
          (row.bot_policy_status !== "not_evaluated" && row.is_bot !== 1) ||
          typeof row.policy_revision !== "number" || !Number.isSafeInteger(row.policy_revision) || row.policy_revision < 1 ||
          typeof row.group_seconds !== "number" || row.group_seconds !== Math.max(300, row.window_seconds) ||
          typeof row.group_start !== "number" || !Number.isSafeInteger(row.group_start) || row.group_start < 0 ||
          typeof row.related_count !== "number" || !Number.isSafeInteger(row.related_count) ||
          row.related_count < 1 || row.related_count > 10000) throw new Error("REVIEW_UNAVAILABLE");
      return { incident_id: row.incident_id, decided_at: row.decided_at,
        observed_members: row.observed_members, join_threshold: row.join_threshold, window_seconds: row.window_seconds,
        reason_code: row.reason_code === "RAID_THRESHOLD_EXCEEDED" ? "RAID_THRESHOLD_EXCEEDED" as const : "BOT_ARRIVAL_OBSERVED" as const,
        severity: row.severity === "elevated" ? "elevated" as const : row.severity === "moderate" ? "moderate" as const : "unclassified" as const,
        bot_policy_status: row.bot_policy_status === "listed" ? "listed" as const : row.bot_policy_status === "unlisted" ? "unlisted" as const : "not_evaluated" as const,
        review: row.action_id === null ? null : result(row),
        correlation: { policy_revision: row.policy_revision, window_seconds: row.group_seconds,
          start: new Date(row.group_start * 1000).toISOString(), related_count: row.related_count } };
    });
    const last = entries[4];
    const next = last && rows.length > 5 ? [
      last.review === null || last.review.status === "pending" ? 0 : 1,
      last.severity === "elevated" ? 0 : last.severity === "moderate" ? 1 : 2,
      last.decided_at, last.incident_id,
    ].join("|") : null;
    return { entries, next_cursor: next };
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
      return pageIncidentReviews(guildId, null, now).entries;
    },
    pageIncidentReviews,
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
