import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { validateDataDirectory } from "../configuration.js";
import { isSnowflake } from "../identifiers.js";

const MIGRATIONS = [
  new URL("../../../../database/migrations/001_guilds.sql", import.meta.url),
  new URL("../../../../database/migrations/002_guild_exemptions.sql", import.meta.url),
];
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
    db.exec("BEGIN IMMEDIATE");
    try {
      const version = db.prepare("PRAGMA user_version").get()?.user_version;
      if (version === 0) {
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 1").get()) {
          throw new Error("UNRECOGNIZED_DATABASE");
        }
      } else if (version !== 1 && version !== 2) {
        throw new Error("UNSUPPORTED_SCHEMA_VERSION");
      }
      // Only fixed versioned files are executed, in one transaction.
      for (let index = Number(version); index < MIGRATIONS.length; index++) {
        const migration = MIGRATIONS[index];
        if (!migration) throw new Error("UNSUPPORTED_SCHEMA_VERSION");
        db.exec(readFileSync(migration, "utf8"));
      }
      db.exec("PRAGMA user_version = 2");
      if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("STORAGE_INTEGRITY_FAILED");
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
    return {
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
