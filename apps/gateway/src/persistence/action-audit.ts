import type { DatabaseSync } from "node:sqlite";
import { isSnowflake, isUuidV4 } from "../identifiers.js";

const DAY = 86400000;
function isKind(value: unknown): value is "review" | "timeout" | "restriction" {
  return value === "review" || value === "timeout" || value === "restriction";
}
const states = {
  review: ["pending", "succeeded", "cancelled"],
  timeout: ["pending", "failed", "unknown", "succeeded", "reconciled"],
  restriction: ["apply_unknown", "applied", "release_unknown", "released", "failed", "reconciled"],
} as const;

export function actionAudit(db: DatabaseSync) {
  // Project the existing journals; do not duplicate personal data or extend retention.
  const recent = db.prepare(`
    WITH audit AS (
      SELECT 'review' AS kind, r.action_id, r.status,
        CAST(round(unixepoch(coalesce(r.resolved_at, r.created_at), 'subsec') * 1000) AS INTEGER) AS changed_ms,
        coalesce(r.resolved_by, r.prepared_by) AS actor_id
      FROM incident_reviews r JOIN member_observations o USING (incident_id)
      JOIN member_events e USING (event_id)
      WHERE e.guild_id = ? AND e.occurred_at > ?
      UNION ALL
      SELECT 'timeout', action_id, status, coalesce(resolved_ms, created_ms),
        CASE WHEN resolved_ms IS NULL THEN prepared_by ELSE resolved_by END
      FROM manual_timeouts WHERE guild_id = ? AND (
        status = 'unknown' OR (status = 'pending' AND created_ms >= ?)
        OR (status IN ('failed', 'succeeded', 'reconciled') AND resolved_ms >= ?))
      UNION ALL
      SELECT 'restriction', action_id, status, updated_ms, updated_by
      FROM quarantine_actions WHERE guild_id = ? AND (
        status IN ('apply_unknown', 'applied', 'release_unknown')
        OR (status IN ('released', 'failed', 'reconciled') AND updated_ms > ?))
    )
    SELECT * FROM audit WHERE changed_ms <= ?
      AND (? = 0 OR status IN ('unknown', 'apply_unknown', 'release_unknown'))
      AND (changed_ms < ? OR (changed_ms = ? AND (kind > ? OR (kind = ? AND action_id > ?))))
    ORDER BY changed_ms DESC, kind, action_id LIMIT 6
  `);
  return {
    listActionAudit(guildId: string, cursor: string | null, now = Date.now(), filter: string | null = null) {
      if (filter !== null && filter !== "unknown") throw new Error("AUDIT_UNAVAILABLE");
      const prefix = filter === "unknown" ? "u:" : "";
      if (!isSnowflake(guildId) || !Number.isSafeInteger(now) || now < DAY || now > 8640000000000000) {
        throw new Error("AUDIT_UNAVAILABLE");
      }
      let time = now, kind = "", id = "";
      if (cursor !== null) {
        if (typeof cursor !== "string" || cursor.length > 67 || !cursor.startsWith(prefix)) {
          throw new Error("AUDIT_UNAVAILABLE");
        }
        const parts = cursor.slice(prefix.length).split(":");
        const [stamp, source, action] = parts;
        if (parts.length !== 3 || !stamp || !/^[1-9][0-9]{0,15}$/.test(stamp) ||
            !isKind(source) || (filter === "unknown" && source === "review") || !isUuidV4(action) ||
            !Number.isSafeInteger(Number(stamp)) || Number(stamp) > now) {
          throw new Error("AUDIT_UNAVAILABLE");
        }
        time = Number(stamp); kind = source; id = action;
      }
      const rows = recent.all(guildId, new Date(now - DAY).toISOString(), guildId, now - 120000, now - DAY,
        guildId, now - DAY, now, Number(filter === "unknown"), time, time, kind, kind, id).map(row => {
        if (!isKind(row.kind) || !isUuidV4(row.action_id) || typeof row.status !== "string" ||
            !(states[row.kind] as readonly string[]).includes(row.status) ||
            typeof row.changed_ms !== "number" || !Number.isSafeInteger(row.changed_ms) || row.changed_ms < 1 ||
            (row.actor_id !== null && !isSnowflake(row.actor_id))) throw new Error("AUDIT_UNAVAILABLE");
        return { kind: row.kind, action_id: row.action_id, status: row.status,
          changed_ms: row.changed_ms, actor_id: row.actor_id };
      });
      const entries = rows.slice(0, 5), last = entries[4];
      return { entries, next_cursor: rows.length > 5 && last ?
        prefix + [last.changed_ms, last.kind, last.action_id].join(":") : null };
    },
  };
}
