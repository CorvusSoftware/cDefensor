import type { DatabaseSync } from "node:sqlite";
import { isSnowflake, isUuidV4 } from "../identifiers.js";
import { planSendRestriction } from "../enforcement/quarantine-preview.js";
import type { Overwrite } from "../enforcement/quarantine-preview.js";

type State = "apply_unknown" | "applied" | "release_unknown" | "released" | "failed" | "reconciled";
function decode(row: Record<string, unknown> | undefined) {
  if (!row || !isUuidV4(row.action_id) || !isSnowflake(row.guild_id) ||
      !isSnowflake(row.channel_id) || !isSnowflake(row.member_id) || !isSnowflake(row.applied_by) ||
      typeof row.joined_at !== "string" || row.joined_at.length !== 24 ||
      !Number.isFinite(Date.parse(row.joined_at)) || new Date(row.joined_at).toISOString() !== row.joined_at ||
      typeof row.created_ms !== "number" || !Number.isSafeInteger(row.created_ms) || row.created_ms < 0 ||
      typeof row.updated_ms !== "number" || !Number.isSafeInteger(row.updated_ms) || row.updated_ms < row.created_ms ||
      !isSnowflake(row.updated_by) ||
      (row.release_by !== null && !isSnowflake(row.release_by)) ||
      (row.release_ms !== null && (typeof row.release_ms !== "number" || !Number.isSafeInteger(row.release_ms) ||
        row.release_ms < row.created_ms || row.release_ms > row.updated_ms)) ||
      (row.release_by === null) !== (row.release_ms === null) ||
      typeof row.policy_revision !== "number" || !Number.isSafeInteger(row.policy_revision) || row.policy_revision < 1 ||
      (row.status !== "apply_unknown" && row.status !== "applied" && row.status !== "release_unknown" &&
       row.status !== "released" && row.status !== "failed" && row.status !== "reconciled")) {
    throw new Error("QUARANTINE_ACTION_UNAVAILABLE");
  }
  let before: Overwrite;
  if (row.before_allow === null && row.before_deny === null) before = null;
  else if (typeof row.before_allow === "string" && typeof row.before_deny === "string") {
    before = { allow: row.before_allow, deny: row.before_deny };
  } else throw new Error("QUARANTINE_ACTION_UNAVAILABLE");
  const plan = planSendRestriction(before);
  if (!plan.changed || row.planned_allow !== plan.planned.allow || row.planned_deny !== plan.planned.deny) {
    throw new Error("QUARANTINE_ACTION_UNAVAILABLE");
  }
  return { action_id: row.action_id, guild_id: row.guild_id, channel_id: row.channel_id,
    member_id: row.member_id, joined_at: row.joined_at, policy_revision: row.policy_revision,
    status: row.status as State, created_ms: row.created_ms, applied_by: row.applied_by,
    release_by: row.release_by, release_ms: row.release_ms, updated_by: row.updated_by, updated_ms: row.updated_ms, ...plan };
}
export type QuarantineAction = ReturnType<typeof decode>;

export function quarantineActions(db: DatabaseSync) {
  const get = db.prepare(`
    SELECT * FROM quarantine_actions WHERE guild_id = ? AND action_id = ?
      AND (status IN ('apply_unknown','applied','release_unknown') OR updated_ms > ?)
  `);
  const list = db.prepare(`
    SELECT * FROM quarantine_actions WHERE guild_id = ? AND status IN ('apply_unknown','applied','release_unknown')
    ORDER BY created_ms, action_id LIMIT 32
  `);
  const claim = db.prepare(`
    INSERT INTO quarantine_actions (action_id, guild_id, channel_id, member_id, joined_at,
      policy_revision, before_allow, before_deny, planned_allow, planned_deny, applied_by,
      created_ms, updated_by, updated_ms, status)
    SELECT q.plan_id, q.guild_id, q.channel_id, q.member_id, q.joined_at, q.policy_revision,
      q.before_allow, q.before_deny, q.planned_allow, q.planned_deny, ?, ?, ?, ?, 'apply_unknown'
    FROM quarantine_plans q JOIN member_policies p USING (guild_id)
    WHERE q.guild_id = ? AND q.plan_id = ? AND q.prepared_by = ?
      AND q.created_ms > ? AND q.created_ms <= ? AND q.joined_at IS NOT NULL
      AND p.raid_mode = 'observe' AND p.policy_revision = q.policy_revision
      AND (SELECT count(*) FROM quarantine_actions WHERE guild_id = q.guild_id) < 32
      AND (SELECT count(*) FROM quarantine_actions) < 1000
  `);
  const removePlan = db.prepare("DELETE FROM quarantine_plans WHERE guild_id = ? AND plan_id = ?");
  const release = db.prepare(`
    UPDATE quarantine_actions SET status = 'release_unknown', release_by = ?, release_ms = ?, updated_by = ?, updated_ms = ?
    WHERE guild_id = ? AND action_id = ? AND status = 'applied'
  `);
  const transition = db.prepare(`
    UPDATE quarantine_actions SET status = ?, updated_by = ?, updated_ms = ?
    WHERE guild_id = ? AND action_id = ? AND status = ?
  `);
  const prune = db.prepare("DELETE FROM quarantine_actions WHERE status IN ('released','failed','reconciled') AND updated_ms <= ?");
  function getQuarantineAction(guildId: string, id: string, now = Date.now()): QuarantineAction | null {
    if (!isSnowflake(guildId) || !isUuidV4(id) || !Number.isSafeInteger(now)) throw new Error("QUARANTINE_ACTION_UNAVAILABLE");
    const row = get.get(guildId, id, now - 86400000);
    return row ? decode(row) : null;
  }
  function requireAction(guildId: string, id: string, now: number): QuarantineAction {
    const row = getQuarantineAction(guildId, id, now);
    if (!row) throw new Error("QUARANTINE_ACTION_UNAVAILABLE");
    return row;
  }
  function purgeQuarantineActions(now = Date.now()): void { prune.run(now - 86400000); }
  purgeQuarantineActions();
  return {
    getQuarantineAction, purgeQuarantineActions,
    listQuarantineActions(guildId: string) {
      if (!isSnowflake(guildId)) throw new Error("QUARANTINE_ACTION_UNAVAILABLE");
      return list.all(guildId).map(decode);
    },
    claimQuarantineAction(guildId: string, id: string, actor: string, now = Date.now()) {
      if (!isSnowflake(actor) || !Number.isSafeInteger(now) || getQuarantineAction(guildId, id, now)) {
        throw new Error("QUARANTINE_ACTION_CONFLICT");
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        purgeQuarantineActions(now);
        if (claim.run(actor, now, actor, now, guildId, id, actor, now - 600000, now).changes !== 1) {
          throw new Error("QUARANTINE_ACTION_CONFLICT");
        }
        removePlan.run(guildId, id);
        const row = requireAction(guildId, id, now);
        db.exec("COMMIT");
        return row;
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
    claimQuarantineRelease(guildId: string, id: string, actor: string, now = Date.now()) {
      requireAction(guildId, id, now);
      if (!isSnowflake(actor) || release.run(actor, now, actor, now, guildId, id).changes !== 1) {
        throw new Error("QUARANTINE_ACTION_CONFLICT");
      }
      return requireAction(guildId, id, now);
    },
    finishQuarantineAction(guildId: string, id: string, actor: string, next: State, now = Date.now()) {
      const row = requireAction(guildId, id, now);
      const allowed = row.status === "apply_unknown" ? ["applied", "failed", "reconciled"] :
        row.status === "applied" ? ["reconciled"] : row.status === "release_unknown" ? ["released", "reconciled"] : [];
      if (!isSnowflake(actor) || !allowed.includes(next) ||
          transition.run(next, actor, now, guildId, id, row.status).changes !== 1) throw new Error("QUARANTINE_ACTION_CONFLICT");
      return requireAction(guildId, id, now);
    },
  };
}
