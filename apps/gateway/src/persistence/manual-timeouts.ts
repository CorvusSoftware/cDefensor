import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isSnowflake, isUuidV4 } from "../identifiers.js";

type State = "pending" | "failed" | "unknown" | "succeeded" | "reconciled";
export type TimeoutAction = {
  action_id: string; incident_id: string; guild_id: string; member_id: string;
  joined_at: string; policy_revision: number; prepared_by: string; created_ms: number;
  previous_until: string | null; requested_until: string | null; status: State; outcome: string | null;
  resolved_by: string | null; resolved_ms: number | null;
};

function decode(row: Record<string, unknown> | undefined): TimeoutAction {
  if (!row || !isUuidV4(row.action_id) || !isUuidV4(row.incident_id) ||
      !isSnowflake(row.guild_id) || !isSnowflake(row.member_id) || !isSnowflake(row.prepared_by) ||
      typeof row.joined_at !== "string" || typeof row.policy_revision !== "number" ||
      !Number.isSafeInteger(row.policy_revision) || typeof row.created_ms !== "number" ||
      !Number.isSafeInteger(row.created_ms) ||
      (row.previous_until !== null && typeof row.previous_until !== "string") ||
      (row.requested_until !== null && typeof row.requested_until !== "string") ||
      (row.outcome !== null && typeof row.outcome !== "string") ||
      (row.resolved_by !== null && !isSnowflake(row.resolved_by)) ||
      (row.resolved_ms !== null && (typeof row.resolved_ms !== "number" || !Number.isSafeInteger(row.resolved_ms))) ||
      (row.status !== "pending" && row.status !== "failed" && row.status !== "unknown" &&
       row.status !== "succeeded" && row.status !== "reconciled")) throw new Error("TIMEOUT_UNAVAILABLE");
  return { action_id: row.action_id, incident_id: row.incident_id, guild_id: row.guild_id,
    member_id: row.member_id, joined_at: row.joined_at, policy_revision: row.policy_revision,
    prepared_by: row.prepared_by, created_ms: row.created_ms, previous_until: row.previous_until,
    requested_until: row.requested_until, status: row.status, outcome: row.outcome,
    resolved_by: row.resolved_by, resolved_ms: row.resolved_ms };
}

export function manualTimeouts(db: DatabaseSync) {
  const get = db.prepare("SELECT * FROM manual_timeouts WHERE guild_id = ? AND action_id = ?");
  const unresolved = db.prepare(`
    SELECT * FROM manual_timeouts
    WHERE guild_id = ? AND (status = 'unknown' OR (status = 'pending' AND created_ms BETWEEN ? AND ?))
      AND (created_ms > ? OR (created_ms = ? AND action_id > ?))
    ORDER BY created_ms, action_id LIMIT 6
  `);
  const byIncident = db.prepare("SELECT * FROM manual_timeouts WHERE guild_id = ? AND incident_id = ?");
  const eligible = db.prepare(`
    SELECT e.member_id, e.occurred_at, e.policy_revision
    FROM member_events e JOIN member_observations o USING (event_id)
    JOIN incident_reviews r USING (incident_id) JOIN member_policies p ON p.guild_id = e.guild_id
    WHERE e.guild_id = ? AND o.incident_id = ? AND e.is_bot = 0 AND o.reason_code = 'RAID_THRESHOLD_EXCEEDED' AND r.status = 'succeeded' AND r.resolved_by = ?
      AND p.raid_mode = 'observe' AND p.policy_revision = e.policy_revision
      AND e.occurred_at > ? AND o.decided_at <= ?
  `);
  const reserve = db.prepare(`
    INSERT INTO manual_timeouts (action_id, incident_id, guild_id, member_id, joined_at,
      policy_revision, prepared_by, created_ms, previous_until, status)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending'
    WHERE (SELECT count(*) FROM manual_timeouts WHERE guild_id = ?) < 256
      AND (SELECT count(*) FROM manual_timeouts) < 10000
  `);
  const claim = db.prepare(`
    UPDATE manual_timeouts SET status = 'unknown', requested_until = ?
    WHERE guild_id = ? AND action_id = ? AND status = 'pending' AND prepared_by = ?
      AND created_ms BETWEEN ? AND ?
  `);
  const finish = db.prepare(`
    UPDATE manual_timeouts SET status = ?, outcome = ?, resolved_by = ?, resolved_ms = ?
    WHERE guild_id = ? AND action_id = ? AND status = 'unknown'
  `);
  const expire = db.prepare("UPDATE manual_timeouts SET status = 'failed', outcome = 'EXPIRED', resolved_ms = ? WHERE status = 'pending' AND created_ms < ?");
  const prune = db.prepare("DELETE FROM manual_timeouts WHERE status IN ('failed', 'succeeded', 'reconciled') AND resolved_ms < ?");

  function source(guildId: string, incidentId: string, actor: string, now: number) {
    if (!isSnowflake(guildId) || !isUuidV4(incidentId) || !isSnowflake(actor) || !Number.isSafeInteger(now)) throw new Error("TIMEOUT_UNAVAILABLE");
    const row = eligible.get(guildId, incidentId, actor, new Date(now - 86400000).toISOString(), new Date(now).toISOString());
    if (!row || !isSnowflake(row.member_id) || typeof row.occurred_at !== "string" ||
        typeof row.policy_revision !== "number") throw new Error("TIMEOUT_UNAVAILABLE");
    return { member_id: row.member_id, joined_at: row.occurred_at, policy_revision: row.policy_revision };
  }
  function retained(row: TimeoutAction, now: number): TimeoutAction {
    if (!Number.isSafeInteger(now) ||
        (row.status === "pending" && (row.created_ms < now - 120000 || row.created_ms > now)) ||
        (row.resolved_ms !== null && row.resolved_ms < now - 86400000)) {
      throw new Error("TIMEOUT_UNAVAILABLE");
    }
    return row;
  }
  function getManualTimeout(guildId: string, actionId: string, now = Date.now()): TimeoutAction {
    if (!isSnowflake(guildId) || !isUuidV4(actionId)) throw new Error("TIMEOUT_UNAVAILABLE");
    return retained(decode(get.get(guildId, actionId)), now);
  }
  function purgeManualTimeouts(now = Date.now()): void {
    expire.run(now, now - 120000);
    prune.run(now - 86400000);
  }
  purgeManualTimeouts();
  return {
    getManualTimeout, purgeManualTimeouts,
    listUnresolvedTimeouts(guildId: string, cursor: string | null, now = Date.now()) {
      if (!isSnowflake(guildId) || !Number.isSafeInteger(now) || now < 120000) {
        throw new Error("TIMEOUT_UNAVAILABLE");
      }
      if (cursor !== null && !isUuidV4(cursor)) throw new Error("TIMEOUT_UNAVAILABLE");
      // A cursor locates the next page even if its pending action just expired.
      const after = cursor === null ? null : decode(get.get(guildId, cursor));
      const start = after?.created_ms ?? 0;
      const rows = unresolved.all(guildId, now - 120000, now, start, start, after?.action_id ?? "").map(decode);
      const actions = rows.slice(0, 5);
      return { actions, next_cursor: rows.length > 5 ? actions[4]?.action_id ?? null : null };
    },
    getTimeoutSource: source,
    prepareManualTimeout(guildId: string, incidentId: string, actor: string, prior: string | null, now: number): TimeoutAction {
      const e = source(guildId, incidentId, actor, now);
      const old = byIncident.get(guildId, incidentId);
      if (old) return retained(decode(old), now);
      purgeManualTimeouts(now);
      if (reserve.run(randomUUID(), incidentId, guildId, e.member_id, e.joined_at,
        e.policy_revision, actor, now, prior, guildId).changes !== 1) throw new Error("TIMEOUT_CAPACITY");
      return decode(byIncident.get(guildId, incidentId));
    },
    claimManualTimeout(guildId: string, actionId: string, actor: string, now: number): TimeoutAction {
      const row = getManualTimeout(guildId, actionId, now);
      const e = source(guildId, row.incident_id, actor, now);
      if (e.member_id !== row.member_id || e.joined_at !== row.joined_at || e.policy_revision !== row.policy_revision ||
          claim.run(new Date(now + 60000).toISOString(), guildId, actionId, actor, now - 120000, now).changes !== 1) {
        throw new Error("TIMEOUT_STATE_CONFLICT");
      }
      return getManualTimeout(guildId, actionId, now);
    },
    finishManualTimeout(guildId: string, actionId: string,
      status: "succeeded" | "failed" | "reconciled", outcome: "MATCHED" | "REJECTED" | "UNCONFIRMED",
      actor: string, now = Date.now()): TimeoutAction {
      if (!isSnowflake(actor) || !Number.isSafeInteger(now)) throw new Error("TIMEOUT_UNAVAILABLE");
      if (finish.run(status, outcome, actor, now, guildId, actionId).changes !== 1) throw new Error("TIMEOUT_STATE_CONFLICT");
      return getManualTimeout(guildId, actionId, now);
    },
  };
}
