import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isSnowflake, isUuidV4 } from "../identifiers.js";
import { planSendRestriction, sameOverwrite } from "../enforcement/quarantine-preview.js";
import type { Overwrite } from "../enforcement/quarantine-preview.js";

const TTL = 600000;
function clock(now: number): number {
  if (!Number.isSafeInteger(now) || now < TTL) throw new Error("QUARANTINE_PLAN_UNAVAILABLE");
  return now - TTL;
}
function decode(row: Record<string, unknown> | undefined) {
  if (!row || !isUuidV4(row.plan_id) || !isSnowflake(row.guild_id) ||
      !isSnowflake(row.channel_id) || !isSnowflake(row.member_id) || !isSnowflake(row.prepared_by) ||
      typeof row.created_ms !== "number" || !Number.isSafeInteger(row.created_ms)) {
    throw new Error("QUARANTINE_PLAN_UNAVAILABLE");
  }
  let before: Overwrite;
  if (row.before_allow === null && row.before_deny === null) before = null;
  else if (typeof row.before_allow === "string" && typeof row.before_deny === "string") {
    before = { allow: row.before_allow, deny: row.before_deny };
  } else throw new Error("QUARANTINE_PLAN_UNAVAILABLE");
  const plan = planSendRestriction(before);
  if (!plan.changed || row.planned_allow !== plan.planned.allow || row.planned_deny !== plan.planned.deny) {
    throw new Error("QUARANTINE_PLAN_UNAVAILABLE");
  }
  return { plan_id: row.plan_id, guild_id: row.guild_id, channel_id: row.channel_id,
    member_id: row.member_id, prepared_by: row.prepared_by, created_ms: row.created_ms,
    joined_at: typeof row.joined_at === "string" ? row.joined_at : null,
    policy_revision: typeof row.policy_revision === "number" ? row.policy_revision : null, ...plan };
}

export function quarantinePlans(db: DatabaseSync) {
  const prune = db.prepare("DELETE FROM quarantine_plans WHERE created_ms <= ?");
  const get = db.prepare("SELECT * FROM quarantine_plans WHERE guild_id = ? AND plan_id = ? AND created_ms > ? AND created_ms <= ?");
  const byTarget = db.prepare("SELECT * FROM quarantine_plans WHERE guild_id = ? AND channel_id = ? AND member_id = ?");
  const insert = db.prepare(`
    INSERT INTO quarantine_plans (plan_id, guild_id, channel_id, member_id, prepared_by, created_ms,
      before_allow, before_deny, planned_allow, planned_deny, joined_at, policy_revision)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE (SELECT count(*) FROM quarantine_plans WHERE guild_id = ?) < 32
      AND (SELECT count(*) FROM quarantine_plans) < 1000
  `);
  const remove = db.prepare("DELETE FROM quarantine_plans WHERE guild_id = ? AND plan_id = ?");
  function purgeQuarantinePlans(now = Date.now()): void { prune.run(clock(now)); }
  function getQuarantinePlan(guildId: string, id: string, now = Date.now()) {
    if (!isSnowflake(guildId) || !isUuidV4(id)) throw new Error("QUARANTINE_PLAN_UNAVAILABLE");
    return decode(get.get(guildId, id, clock(now), now));
  }
  purgeQuarantinePlans();
  return {
    purgeQuarantinePlans, getQuarantinePlan,
    saveQuarantinePlan(guildId: string, channelId: string, memberId: string, actorId: string,
      before: Overwrite, now = Date.now(), context?: { joined_at: string; policy_revision: number }) {
      if (![guildId, channelId, memberId, actorId].every(isSnowflake)) throw new Error("QUARANTINE_PLAN_UNAVAILABLE");
      if (context && (context.joined_at.length !== 24 || !Number.isFinite(Date.parse(context.joined_at)) ||
          new Date(context.joined_at).toISOString() !== context.joined_at ||
          !Number.isSafeInteger(context.policy_revision) || context.policy_revision < 1)) throw new Error("QUARANTINE_PLAN_UNAVAILABLE");
      const plan = planSendRestriction(before);
      if (!plan.changed) throw new Error("QUARANTINE_PLAN_UNAVAILABLE");
      purgeQuarantinePlans(now);
      const old = byTarget.get(guildId, channelId, memberId);
      if (old) {
        const saved = decode(old);
        if (saved.created_ms > now || saved.prepared_by !== actorId || !sameOverwrite(saved.before, before) ||
            saved.joined_at !== (context?.joined_at ?? null) || saved.policy_revision !== (context?.policy_revision ?? null)) {
          throw new Error("QUARANTINE_PLAN_CONFLICT");
        }
        return saved;
      }
      const id = randomUUID();
      if (insert.run(id, guildId, channelId, memberId, actorId, now, before?.allow ?? null, before?.deny ?? null,
        plan.planned.allow, plan.planned.deny, context?.joined_at ?? null, context?.policy_revision ?? null, guildId).changes !== 1) throw new Error("QUARANTINE_PLAN_CAPACITY");
      return getQuarantinePlan(guildId, id, now);
    },
    discardQuarantinePlan(guildId: string, id: string, now = Date.now()): void {
      getQuarantinePlan(guildId, id, now);
      remove.run(guildId, id);
    },
  };
}
