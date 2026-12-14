import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { validateDataDirectory } from "../configuration.js";
import { isSnowflake } from "../identifiers.js";
import { memberEventJournal } from "./member-events.js";
import { incidentReviews } from "./incident-reviews.js";
import { manualTimeouts } from "./manual-timeouts.js";
import { quarantinePlans } from "./quarantine-plans.js";
import { quarantineActions } from "./quarantine-actions.js";
import { actionAudit } from "./action-audit.js";
import { roleObservations } from "./role-observations.js";

const MIGRATIONS = [
  new URL("../../../../database/migrations/001_guilds.sql", import.meta.url),
  new URL("../../../../database/migrations/002_guild_exemptions.sql", import.meta.url),
  new URL("../../../../database/migrations/003_member_policies.sql", import.meta.url),
  new URL("../../../../database/migrations/004_member_events.sql", import.meta.url),
  new URL("../../../../database/migrations/005_member_observations.sql", import.meta.url),
  new URL("../../../../database/migrations/006_incident_reviews.sql", import.meta.url),
  new URL("../../../../database/migrations/007_manual_timeouts.sql", import.meta.url),
  new URL("../../../../database/migrations/008_quarantine_plans.sql", import.meta.url),
  new URL("../../../../database/migrations/009_quarantine_actions.sql", import.meta.url),
  new URL("../../../../database/migrations/010_incident_triage.sql", import.meta.url),
  new URL("../../../../database/migrations/011_bot_arrival_observations.sql", import.meta.url),
  new URL("../../../../database/migrations/012_bot_allowlist.sql", import.meta.url),
  new URL("../../../../database/migrations/013_role_permission_observations.sql", import.meta.url),
  new URL("../../../../database/migrations/014_member_role_observations.sql", import.meta.url),
  new URL("../../../../database/migrations/015_role_permission_triage.sql", import.meta.url),
  new URL("../../../../database/migrations/016_member_role_triage.sql", import.meta.url),
  new URL("../../../../database/migrations/017_deferred_member_observations.sql", import.meta.url),
];
type RaidMode = "disabled" | "observe";
function isRaidMode(value: unknown): value is RaidMode {
  return value === "disabled" || value === "observe";
}
function integerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

export type ExemptionKind = "member" | "role" | "channel";
export function isExemptionKind(value: unknown): value is ExemptionKind {
  return value === "member" || value === "role" || value === "channel";
}

export function openStorage(directory: string) {
  directory = validateDataDirectory(directory);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Keep the reservation in a separate database so it cannot block business writes.
  const lock = new DatabaseSync(join(directory, "gateway-lock.sqlite"));
  try {
    lock.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
  } catch {
    lock.close();
    throw new Error("STORAGE_LOCK_UNAVAILABLE");
  }
  try {
    const storage = openGuildStorage(directory);
    let closed = false;
    return {
      ...storage,
      close(): void {
        if (closed) return;
        storage.close();
        lock.close();
        closed = true;
      },
    };
  } catch (error) {
    lock.close();
    throw error;
  }
}

function openGuildStorage(directory: string) {
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"), {
    enableForeignKeyConstraints: true,
    enableDoubleQuotedStringLiterals: false,
    allowExtension: false,
  });
  try {
    db.exec("PRAGMA busy_timeout = 0; PRAGMA trusted_schema = OFF;");
    if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok") {
      throw new Error("STORAGE_INTEGRITY_FAILED");
    }
    if (db.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode !== "wal") {
      throw new Error("STORAGE_WAL_UNAVAILABLE");
    }
    // Clear deleted cells and discard stale WAL frames when SQLite can reset the log.
    if (db.prepare("PRAGMA secure_delete = ON").get()?.secure_delete !== 1 ||
        db.prepare("PRAGMA journal_size_limit = 0").get()?.journal_size_limit !== 0) {
      throw new Error("STORAGE_RETENTION_UNAVAILABLE");
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const version = db.prepare("PRAGMA user_version").get()?.user_version;
      if (version === 0) {
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 1").get()) {
          throw new Error("UNRECOGNIZED_DATABASE");
        }
      } else if (!integerIn(version, 1, MIGRATIONS.length)) {
        throw new Error("UNSUPPORTED_SCHEMA_VERSION");
      }
      // Only fixed versioned files are executed, in one transaction.
      for (let index = Number(version); index < MIGRATIONS.length; index++) {
        const migration = MIGRATIONS[index];
        if (!migration) throw new Error("UNSUPPORTED_SCHEMA_VERSION");
        db.exec(readFileSync(migration, "utf8"));
      }
      db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
      if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("STORAGE_INTEGRITY_FAILED");
      if (db.prepare("SELECT 1 FROM guilds LEFT JOIN member_policies USING (guild_id) WHERE policy_revision IS NULL LIMIT 1").get()) {
        throw new Error("STORAGE_INTEGRITY_FAILED");
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    const insert = db.prepare("INSERT INTO guilds (guild_id) VALUES (?) ON CONFLICT(guild_id) DO NOTHING");
    const find = db.prepare("SELECT guild_id FROM guilds WHERE guild_id = ?");
    const exemption = db.prepare("SELECT 1 FROM guild_exemptions WHERE guild_id = ? AND subject_kind = ? AND subject_id = ?");
    const addExemption = db.prepare(`
      INSERT INTO guild_exemptions (guild_id, subject_kind, subject_id)
      SELECT ?, ?, ? WHERE (SELECT count(*) FROM guild_exemptions WHERE guild_id = ?) < 256
      ON CONFLICT(guild_id, subject_kind, subject_id) DO NOTHING
    `);
    const removeExemption = db.prepare("DELETE FROM guild_exemptions WHERE guild_id = ? AND subject_kind = ? AND subject_id = ?");
    function checkExemptionKey(guildId: string, kind: ExemptionKind, id: string): void {
      if (!isSnowflake(guildId) || !isSnowflake(id) || !isExemptionKind(kind) ||
          (kind === "role" && id === guildId) || !find.get(guildId)) {
        throw new Error("INVALID_EXEMPTION_KEY");
      }
    }
    const readPolicy = db.prepare("SELECT * FROM member_policies WHERE guild_id = ?");
    const updatePolicy = db.prepare(`
      UPDATE member_policies
      SET raid_mode = ?, join_threshold = ?, window_seconds = ?, policy_revision = policy_revision + 1
      WHERE guild_id = ? AND policy_revision = ? AND policy_revision < 9007199254740991
      RETURNING *
    `);
    function decodePolicy(guildId: string, row: Record<string, unknown> | undefined) {
      if (!row || row.guild_id !== guildId || !isRaidMode(row.raid_mode) ||
          !integerIn(row.policy_revision, 1, Number.MAX_SAFE_INTEGER) ||
          !integerIn(row.join_threshold, 2, 10000) || !integerIn(row.window_seconds, 1, 3600)) {
        throw new Error("POLICY_UNAVAILABLE");
      }
      return {
        schema_version: 1 as const, guild_id: guildId, policy_revision: row.policy_revision,
        raid_mode: row.raid_mode, join_threshold: row.join_threshold, window_seconds: row.window_seconds,
      };
    }
    function getMemberPolicy(guildId: string) {
      if (!isSnowflake(guildId) || !find.get(guildId)) throw new Error("INVALID_GUILD_ID");
      return decodePolicy(guildId, readPolicy.get(guildId));
    }
    const readBots = db.prepare("SELECT bot_id FROM guild_allowed_bots WHERE guild_id = ? ORDER BY bot_id LIMIT 33");
    const hasBot = db.prepare("SELECT 1 FROM guild_allowed_bots WHERE guild_id = ? AND bot_id = ?");
    const addBot = db.prepare("INSERT INTO guild_allowed_bots VALUES (?, ?) ON CONFLICT DO NOTHING");
    const removeBot = db.prepare("DELETE FROM guild_allowed_bots WHERE guild_id = ? AND bot_id = ?");
    const reviseBots = db.prepare(`
      UPDATE member_policies SET bot_allowlist_enabled = ?, policy_revision = policy_revision + 1
      WHERE guild_id = ? AND policy_revision = ? AND policy_revision < 9007199254740991
    `);
    function botMode(guildId: string): boolean {
      const row = readPolicy.get(guildId);
      if (!row || (row.bot_allowlist_enabled !== 0 && row.bot_allowlist_enabled !== 1)) throw new Error("BOT_POLICY_UNAVAILABLE");
      return row.bot_allowlist_enabled === 1;
    }
    function getBotPolicy(guildId: string) {
      const policy = getMemberPolicy(guildId);
      const ids = readBots.all(guildId).map(row => {
        if (!isSnowflake(row.bot_id)) throw new Error("BOT_POLICY_UNAVAILABLE");
        return row.bot_id;
      });
      if (ids.length > 32) throw new Error("BOT_POLICY_UNAVAILABLE");
      return { revision: policy.policy_revision, enabled: botMode(guildId), ids };
    }
    function inspectBotPolicy(guildId: string, botId: string): "not_evaluated" | "listed" | "unlisted" {
      if (!isSnowflake(guildId) || !isSnowflake(botId)) throw new Error("BOT_POLICY_UNAVAILABLE");
      return !botMode(guildId) ? "not_evaluated" : hasBot.get(guildId, botId) ? "listed" : "unlisted";
    }
    return {
      ...memberEventJournal(db, getMemberPolicy, inspectBotPolicy),
      getBotPolicy,
      setBotPolicy(guildId: string, revision: number, operation: "enable" | "disable" | "add" | "remove", botId: string | null) {
        if (!integerIn(revision, 1, Number.MAX_SAFE_INTEGER) ||
            !["enable", "disable", "add", "remove"].includes(operation) ||
            (operation === "add" || operation === "remove" ? !isSnowflake(botId) : botId !== null)) {
          throw new Error("INVALID_BOT_POLICY");
        }
        db.exec("BEGIN IMMEDIATE");
        try {
          const previous = getBotPolicy(guildId);
          if (previous.revision !== revision) throw new Error("POLICY_REVISION_CONFLICT");
          const enabled = operation === "enable" ? true : operation === "disable" ? false : previous.enabled;
          if (operation === "add" && isSnowflake(botId)) {
            if (!previous.ids.includes(botId) && previous.ids.length === 32) throw new Error("BOT_POLICY_LIMIT");
            addBot.run(guildId, botId);
          } else if (operation === "remove" && isSnowflake(botId)) {
            removeBot.run(guildId, botId);
          }
          if (reviseBots.run(Number(enabled), guildId, revision).changes !== 1) throw new Error("POLICY_REVISION_CONFLICT");
          const result = getBotPolicy(guildId);
          db.exec("COMMIT");
          return result;
        } catch (error) { db.exec("ROLLBACK"); throw error; }
      },
      ...incidentReviews(db),
      ...manualTimeouts(db),
      ...quarantinePlans(db),
      ...quarantineActions(db),
      ...actionAudit(db),
      ...roleObservations(db, getMemberPolicy),
      getMemberPolicy,
      setMemberPolicy(guildId: string, expectedRevision: number, mode: string, threshold: number, window: number) {
        if (!isSnowflake(guildId) || !integerIn(expectedRevision, 1, Number.MAX_SAFE_INTEGER) ||
            !isRaidMode(mode) || !integerIn(threshold, 2, 10000) || !integerIn(window, 1, 3600)) {
          throw new Error("INVALID_MEMBER_POLICY");
        }
        // Compare and increment in the same SQL statement; stale writers cannot overwrite.
        const row = updatePolicy.get(mode, threshold, window, guildId, expectedRevision);
        if (!row) {
          const current = getMemberPolicy(guildId);
          if (current.policy_revision === Number.MAX_SAFE_INTEGER) throw new Error("POLICY_REVISION_EXHAUSTED");
          throw new Error("POLICY_REVISION_CONFLICT");
        }
        return decodePolicy(guildId, row);
      },
      hasExemption(guildId: string, kind: ExemptionKind, id: string): boolean {
        checkExemptionKey(guildId, kind, id);
        return exemption.get(guildId, kind, id) !== undefined;
      },
      setExemption(guildId: string, kind: ExemptionKind, id: string, enabled: boolean): void {
        checkExemptionKey(guildId, kind, id);
        if (typeof enabled !== "boolean") throw new Error("INVALID_EXEMPTION_KEY");
        if (!enabled) {
          removeExemption.run(guildId, kind, id);
          return;
        }
        addExemption.run(guildId, kind, id, guildId);
        if (!exemption.get(guildId, kind, id)) throw new Error("EXEMPTION_LIMIT");
      },
      registerGuild(guildId: string): void {
        if (typeof guildId !== "string") throw new Error("INVALID_GUILD_ID");
        insert.run(guildId);
      },
      hasGuild(guildId: string): boolean {
        if (typeof guildId !== "string") throw new Error("INVALID_GUILD_ID");
        return find.get(guildId) !== undefined;
      },
      close(): void { db.close(); },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
