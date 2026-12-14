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
  const pruneMember = db.prepare("DELETE FROM member_role_observations WHERE observed_ms <= ?");
  const insertMember = db.prepare(`
    INSERT INTO member_role_observations
      (observation_id, guild_id, member_id, role_id, joined_ms, observed_ms, policy_revision, direction)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?
    WHERE (SELECT count(*) FROM member_role_observations WHERE guild_id = ?) < 128
      AND (SELECT count(*) FROM member_role_observations) < 4096
    ON CONFLICT(guild_id, member_id, role_id, joined_ms, observed_ms, direction) DO NOTHING
  `);
  const listMember = db.prepare(`
    SELECT * FROM member_role_observations WHERE guild_id = ? AND member_id = ?
      AND observed_ms > ? AND observed_ms <= ? ORDER BY observed_ms DESC, observation_id DESC LIMIT 5
  `);
  const readMember = db.prepare(`
    SELECT * FROM member_role_observations WHERE guild_id = ? AND observation_id = ?
      AND observed_ms > ? AND observed_ms <= ?
  `);
  const repeatsMember = db.prepare(`
    SELECT 1 FROM member_role_observations WHERE guild_id = ? AND member_id = ? AND role_id = ?
      AND observation_id <> ? AND direction = ? AND observed_ms BETWEEN ? AND ? LIMIT 1
  `);
  function decodeMember(row: Record<string, unknown> | undefined) {
    if (!row || !isUuidV4(row.observation_id) || !isSnowflake(row.member_id) || !isSnowflake(row.role_id) ||
        !isSnowflake(row.guild_id) || row.role_id === row.guild_id ||
        typeof row.joined_ms !== "number" || !Number.isSafeInteger(row.joined_ms) || row.joined_ms < 0 ||
        typeof row.observed_ms !== "number" || !Number.isSafeInteger(row.observed_ms) || row.observed_ms < row.joined_ms ||
        typeof row.policy_revision !== "number" || !Number.isSafeInteger(row.policy_revision) || row.policy_revision < 1 ||
        (row.direction !== "add" && row.direction !== "remove")) throw new Error("ROLE_OBSERVATION_UNAVAILABLE");
    return { observation_id: row.observation_id, member_id: row.member_id, role_id: row.role_id,
      joined_ms: row.joined_ms, observed_ms: row.observed_ms, policy_revision: row.policy_revision,
      direction: row.direction === "add" ? "add" as const : "remove" as const };
  }
  function purgeRoleObservations(now = Date.now()): void {
    const earliest = cutoff(now);
    prune.run(earliest);
    pruneMember.run(earliest);
  }
  purgeRoleObservations();
  return {
    purgeRoleObservations,
    recordMemberRoleChange(guildId: string, memberId: string, roleId: string, joined: number,
      direction: "add" | "remove", now = Date.now()) {
      cutoff(now);
      if (![guildId, memberId, roleId].every(isSnowflake) || guildId === roleId ||
          !Number.isSafeInteger(joined) || joined < 0 || joined > now ||
          (direction !== "add" && direction !== "remove")) throw new Error("INVALID_ROLE_OBSERVATION");
      const policy = getPolicy(guildId);
      if (policy.raid_mode !== "observe") return false;
      return insertMember.run(randomUUID(), guildId, memberId, roleId, joined, now,
        policy.policy_revision, direction, guildId).changes === 1;
    },
    listMemberRoleObservations(guildId: string, memberId: string, now = Date.now()) {
      if (!isSnowflake(guildId) || !isSnowflake(memberId)) throw new Error("INVALID_ROLE_OBSERVATION");
      return listMember.all(guildId, memberId, cutoff(now), now).map(decodeMember);
    },
    getMemberRoleObservation(guildId: string, id: string, now = Date.now()) {
      if (!isSnowflake(guildId) || !isUuidV4(id)) throw new Error("INVALID_ROLE_OBSERVATION");
      const source = decodeMember(readMember.get(guildId, id, cutoff(now), now));
      const repeated = repeatsMember.get(guildId, source.member_id, source.role_id, id, source.direction,
        source.observed_ms - 60000, source.observed_ms + 60000) !== undefined;
      return { ...source, repeated };
    },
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
