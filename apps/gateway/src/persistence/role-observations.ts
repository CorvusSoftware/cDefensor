import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isSnowflake, isUuidV4 } from "../identifiers.js";

const DAY = 86400000;
function validMask(value: unknown): value is string { return value === "0" || isSnowflake(value); }
function cutoff(now: number): number {
  if (!Number.isSafeInteger(now) || now < DAY || now > 8640000000000000) throw new Error("ROLE_OBSERVATION_UNAVAILABLE");
  return now - DAY;
}
function decode(row: Record<string, unknown> | undefined) {
  if (!row || !isUuidV4(row.observation_id) || !isSnowflake(row.role_id) ||
      typeof row.observed_ms !== "number" || !Number.isSafeInteger(row.observed_ms) ||
      typeof row.policy_revision !== "number" || !Number.isSafeInteger(row.policy_revision) || row.policy_revision < 1 ||
      !validMask(row.before_mask) || !validMask(row.after_mask) || row.before_mask === row.after_mask) {
    throw new Error("ROLE_OBSERVATION_UNAVAILABLE");
  }
  return { observation_id: row.observation_id, role_id: row.role_id, observed_ms: row.observed_ms,
    policy_revision: row.policy_revision, before_mask: row.before_mask, after_mask: row.after_mask };
}

export function roleObservations(db: DatabaseSync,
  getPolicy: (guildId: string) => { raid_mode: "disabled" | "observe"; policy_revision: number }) {
  const prune = db.prepare("DELETE FROM role_permission_observations WHERE observed_ms <= ?");
  const insert = db.prepare(`
    INSERT INTO role_permission_observations
      (observation_id, guild_id, role_id, observed_ms, policy_revision, before_mask, after_mask)
    SELECT ?, ?, ?, ?, ?, ?, ?
    WHERE (SELECT count(*) FROM role_permission_observations WHERE guild_id = ?) < 128
      AND (SELECT count(*) FROM role_permission_observations) < 4096
    ON CONFLICT(guild_id, role_id, observed_ms, before_mask, after_mask) DO NOTHING
  `);
  const list = db.prepare(`
    SELECT * FROM role_permission_observations WHERE guild_id = ? AND role_id = ?
      AND observed_ms > ? AND observed_ms <= ? ORDER BY observed_ms DESC, observation_id DESC LIMIT 5
  `);
  const read = db.prepare(`
    SELECT * FROM role_permission_observations WHERE guild_id = ? AND observation_id = ?
      AND observed_ms > ? AND observed_ms <= ?
  `);
  const repeats = db.prepare(`
    SELECT 1 FROM role_permission_observations WHERE guild_id = ? AND role_id = ? AND observation_id <> ?
      AND before_mask = ? AND after_mask = ? AND observed_ms BETWEEN ? AND ? LIMIT 1
  `);
  function purgeRoleObservations(now = Date.now()): void { prune.run(cutoff(now)); }
  purgeRoleObservations();
  return {
    purgeRoleObservations,
    recordRolePermissionChange(guildId: string, roleId: string, before: string, after: string, now = Date.now()) {
      cutoff(now);
      if (!isSnowflake(guildId) || !isSnowflake(roleId) || !validMask(before) || !validMask(after)) {
        throw new Error("INVALID_ROLE_OBSERVATION");
      }
      const policy = getPolicy(guildId);
      if (policy.raid_mode !== "observe" || before === after) return false;
      // A full bounded observation journal is not a reason to perform a moderation action.
      return insert.run(randomUUID(), guildId, roleId, now, policy.policy_revision, before, after, guildId).changes === 1;
    },
    listRoleObservations(guildId: string, roleId: string, now = Date.now()) {
      if (!isSnowflake(guildId) || !isSnowflake(roleId)) throw new Error("INVALID_ROLE_OBSERVATION");
      return list.all(guildId, roleId, cutoff(now), now).map(decode);
    },
    getRoleObservation(guildId: string, id: string, now = Date.now()) {
      if (!isSnowflake(guildId) || !isUuidV4(id)) throw new Error("INVALID_ROLE_OBSERVATION");
      const source = decode(read.get(guildId, id, cutoff(now), now));
      const repeated = repeats.get(guildId, source.role_id, id, source.before_mask, source.after_mask,
        source.observed_ms - 60000, source.observed_ms + 60000) !== undefined;
      return { ...source, repeated };
    },
  };
}
