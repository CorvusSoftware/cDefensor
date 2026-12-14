import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isSnowflake, isUuidV4 } from "../identifiers.js";

const DAY = 86400000;
function isSeverity(value: unknown): value is "other" | "elevated" | "critical" {
  return value === "other" || value === "elevated" || value === "critical";
}
function validMask(value: unknown): value is string { return value === "0" || isSnowflake(value); }
function cutoff(now: number): number {
  if (!Number.isSafeInteger(now) || now < DAY || now > 8640000000000000) throw new Error("ROLE_OBSERVATION_UNAVAILABLE");
  return now - DAY;
}
function decode(row: Record<string, unknown> | undefined) {
  if (!row || !isUuidV4(row.observation_id) || !isSnowflake(row.role_id) ||
      typeof row.observed_ms !== "number" || !Number.isSafeInteger(row.observed_ms) ||
      typeof row.policy_revision !== "number" || !Number.isSafeInteger(row.policy_revision) || row.policy_revision < 1 ||
      !validMask(row.before_mask) || !validMask(row.after_mask) || row.before_mask === row.after_mask ||
      (row.severity !== "unclassified" && !isSeverity(row.severity))) {
    throw new Error("ROLE_OBSERVATION_UNAVAILABLE");
  }
  const severity: "unclassified" | "other" | "elevated" | "critical" = row.severity;
  return { observation_id: row.observation_id, role_id: row.role_id, observed_ms: row.observed_ms,
    policy_revision: row.policy_revision, before_mask: row.before_mask, after_mask: row.after_mask, severity };
}

export function roleObservations(db: DatabaseSync,
  getPolicy: (guildId: string) => { raid_mode: "disabled" | "observe"; policy_revision: number }) {
  const prune = db.prepare("DELETE FROM role_permission_observations WHERE observed_ms <= ?");
  const insert = db.prepare(`
    INSERT INTO role_permission_observations
      (observation_id, guild_id, role_id, observed_ms, policy_revision, before_mask, after_mask, severity)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?
    WHERE (SELECT count(*) FROM role_permission_observations WHERE guild_id = ?) < 128
      AND (SELECT count(*) FROM role_permission_observations) < 4096
    ON CONFLICT(guild_id, role_id, observed_ms, before_mask, after_mask) DO NOTHING
  `);
  const list = db.prepare(`
    SELECT * FROM role_permission_observations WHERE guild_id = ? AND role_id = ?
      AND observed_ms > ? AND observed_ms <= ? ORDER BY observed_ms DESC, observation_id DESC LIMIT 5
  `);
  const priorityFilter = `
    WHERE guild_id = ? AND observed_ms > ? AND observed_ms <= ? AND severity IN ('critical', 'elevated')
      AND (CASE severity WHEN 'critical' THEN 0 ELSE 1 END > ?
        OR (CASE severity WHEN 'critical' THEN 0 ELSE 1 END = ? AND (observed_ms, observation_id) < (?, ?)))
    ORDER BY CASE severity WHEN 'critical' THEN 0 ELSE 1 END, observed_ms DESC, observation_id DESC LIMIT 6
  `;
  const priority = db.prepare("SELECT * FROM role_permission_observations " + priorityFilter);
  const memberPriority = db.prepare("SELECT * FROM member_role_observations " + priorityFilter);
  const read = db.prepare(`
    SELECT * FROM role_permission_observations WHERE guild_id = ? AND observation_id = ?
      AND observed_ms > ? AND observed_ms <= ?
  `);
  const sensitiveChanges = db.prepare(`
    SELECT * FROM role_permission_observations
    WHERE guild_id = ? AND role_id = ? AND policy_revision = ?
      AND observed_ms > ? AND observed_ms <= ? AND severity IN ('critical', 'elevated')
    ORDER BY abs(observed_ms - ?), observed_ms DESC, observation_id DESC LIMIT 128
  `);
  const repeats = db.prepare(`
    SELECT 1 FROM role_permission_observations WHERE guild_id = ? AND role_id = ? AND observation_id <> ?
      AND before_mask = ? AND after_mask = ? AND observed_ms BETWEEN ? AND ? LIMIT 1
  `);
  const pruneMember = db.prepare("DELETE FROM member_role_observations WHERE observed_ms <= ?");
  const insertMember = db.prepare(`
    INSERT INTO member_role_observations
      (observation_id, guild_id, member_id, role_id, joined_ms, observed_ms, policy_revision, direction, role_mask, severity)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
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
  const botArrival = db.prepare(`
    SELECT o.incident_id FROM member_events e JOIN member_observations o USING (event_id)
    WHERE e.guild_id = ? AND e.member_id = ? AND e.occurred_at = ? AND e.policy_revision = ?
      AND e.is_bot = 1 AND o.decided_at <= ?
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
        (row.direction !== "add" && row.direction !== "remove") ||
        (row.role_mask === null ? row.severity !== "unclassified" :
          row.direction !== "add" || !validMask(row.role_mask) || !isSeverity(row.severity) ||
          (row.role_mask === "0" && row.severity !== "other"))) throw new Error("ROLE_OBSERVATION_UNAVAILABLE");
    const role_mask = row.role_mask as string | null;
    const severity = row.severity as "unclassified" | "other" | "elevated" | "critical";
    return { observation_id: row.observation_id, member_id: row.member_id, role_id: row.role_id,
      joined_ms: row.joined_ms, observed_ms: row.observed_ms, policy_revision: row.policy_revision,
      direction: row.direction === "add" ? "add" as const : "remove" as const, role_mask, severity };
  }
  function priorityReader<T extends { severity: string; observed_ms: number; observation_id: string }>(
    statement: typeof priority, parse: (row: Record<string, unknown>) => T, prefix: string) {
    return (guildId: string, cursor: string | null, now = Date.now()) => {
      if (!isSnowflake(guildId)) throw new Error("INVALID_ROLE_OBSERVATION");
      const earliest = cutoff(now);
      let rank = -1, time = now, id = "";
      if (cursor !== null) {
        if (typeof cursor !== "string" || cursor.length > 64 || !cursor.startsWith(prefix)) throw new Error("INVALID_ROLE_OBSERVATION");
        const parts = cursor.slice(prefix.length).split("|");
        const [rawRank, rawTime, rawId] = parts;
        if (parts.length !== 3 || (rawRank !== "0" && rawRank !== "1") ||
            !rawTime || !/^[1-9][0-9]{0,15}$/.test(rawTime) || !Number.isSafeInteger(Number(rawTime)) ||
            Number(rawTime) > now || !isUuidV4(rawId)) throw new Error("INVALID_ROLE_OBSERVATION");
        rank = Number(rawRank); time = Number(rawTime); id = rawId;
      }
      const rows = statement.all(guildId, earliest, now, rank, rank, time, id).map(parse);
      const entries = rows.slice(0, 5), last = entries[4];
      return { entries, next_cursor: rows.length > 5 && last ?
        prefix + [last.severity === "critical" ? 0 : 1, last.observed_ms, last.observation_id].join("|") : null };
    };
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
      direction: "add" | "remove", now = Date.now(),
      evidence?: { mask: string; classify: (before: string, after: string) => string }) {
      cutoff(now);
      if (![guildId, memberId, roleId].every(isSnowflake) || guildId === roleId ||
          !Number.isSafeInteger(joined) || joined < 0 || joined > now ||
          (direction !== "add" && direction !== "remove") ||
          (evidence !== undefined && (direction !== "add" || !validMask(evidence.mask)))) {
        throw new Error("INVALID_ROLE_OBSERVATION");
      }
      const policy = getPolicy(guildId);
      if (policy.raid_mode !== "observe") return false;
      let severity: "unclassified" | "other" | "elevated" | "critical" = "unclassified";
      if (evidence !== undefined) {
        // Zero grants no bits; nonzero masks use the existing Rust classification.
        const classified = evidence.mask === "0" ? "other" : evidence.classify("0", evidence.mask);
        if (!isSeverity(classified)) throw new Error("INVALID_GUARD_RESPONSE");
        severity = classified;
        if (getPolicy(guildId).policy_revision !== policy.policy_revision) throw new Error("POLICY_REVISION_CONFLICT");
      }
      const write = () => insertMember.run(randomUUID(), guildId, memberId, roleId, joined, now,
        policy.policy_revision, direction, evidence?.mask ?? null, severity, guildId).changes === 1;
      return write() || (pruneMember.run(cutoff(now)).changes !== 0 && write());
    },
    listMemberRoleObservations(guildId: string, memberId: string, now = Date.now()) {
      if (!isSnowflake(guildId) || !isSnowflake(memberId)) throw new Error("INVALID_ROLE_OBSERVATION");
      return listMember.all(guildId, memberId, cutoff(now), now).map(decodeMember);
    },
    getRoleGrantContext(guildId: string, id: string, now = Date.now()) {
      if (!isSnowflake(guildId) || !isUuidV4(id)) throw new Error("INVALID_ROLE_OBSERVATION");
      const earliest = cutoff(now);
      const grant = decodeMember(readMember.get(guildId, id, earliest, now));
      if (grant.direction !== "add" || grant.role_mask === null) return null;
      const changes = sensitiveChanges.all(guildId, grant.role_id, grant.policy_revision,
        earliest, now, grant.observed_ms).map(decode);
      // Match the exact membership, including bots that triggered a raid threshold.
      const arrival = grant.joined_ms > earliest && (grant.severity === "critical" || grant.severity === "elevated")
        ? botArrival.get(guildId, grant.member_id, new Date(grant.joined_ms).toISOString(),
          grant.policy_revision, new Date(now).toISOString()) : undefined;
      if (arrival && !isUuidV4(arrival.incident_id)) throw new Error("ROLE_OBSERVATION_UNAVAILABLE");
      return { mask: grant.role_mask, observed_ms: grant.observed_ms, changes,
        bot_incident_id: arrival?.incident_id ?? null };
    },
    getMemberRoleObservation(guildId: string, id: string, now = Date.now()) {
      if (!isSnowflake(guildId) || !isUuidV4(id)) throw new Error("INVALID_ROLE_OBSERVATION");
      const source = decodeMember(readMember.get(guildId, id, cutoff(now), now));
      const repeated = repeatsMember.get(guildId, source.member_id, source.role_id, id, source.direction,
        source.observed_ms - 60000, source.observed_ms + 60000) !== undefined;
      return { ...source, repeated };
    },
    recordRolePermissionChange(guildId: string, roleId: string, before: string, after: string,
      classify: (before: string, after: string) => string, now = Date.now()) {
      cutoff(now);
      if (!isSnowflake(guildId) || !isSnowflake(roleId) || !validMask(before) || !validMask(after)) {
        throw new Error("INVALID_ROLE_OBSERVATION");
      }
      const policy = getPolicy(guildId);
      if (policy.raid_mode !== "observe" || before === after) return false;
      const severity = classify(before, after);
      if (!isSeverity(severity)) throw new Error("INVALID_GUARD_RESPONSE");
      if (getPolicy(guildId).policy_revision !== policy.policy_revision) throw new Error("POLICY_REVISION_CONFLICT");
      // A full bounded observation journal is not a reason to perform a moderation action.
      const write = () => insert.run(randomUUID(), guildId, roleId, now, policy.policy_revision, before, after, severity, guildId).changes === 1;
      return write() || (prune.run(cutoff(now)).changes !== 0 && write());
    },
    listRoleObservations(guildId: string, roleId: string, now = Date.now()) {
      if (!isSnowflake(guildId) || !isSnowflake(roleId)) throw new Error("INVALID_ROLE_OBSERVATION");
      return list.all(guildId, roleId, cutoff(now), now).map(decode);
    },
    listPriorityRoleObservations: priorityReader(priority, decode, ""),
    listPriorityMemberRoleObservations: priorityReader(memberPriority, decodeMember, "m|"),
    getRoleObservation(guildId: string, id: string, now = Date.now()) {
      if (!isSnowflake(guildId) || !isUuidV4(id)) throw new Error("INVALID_ROLE_OBSERVATION");
      const source = decode(read.get(guildId, id, cutoff(now), now));
      const repeated = repeats.get(guildId, source.role_id, id, source.before_mask, source.after_mask,
        source.observed_ms - 60000, source.observed_ms + 60000) !== undefined;
      return { ...source, repeated };
    },
  };
}
