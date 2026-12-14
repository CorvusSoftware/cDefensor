import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { validateDataDirectory } from "../configuration.js";

const MIGRATION = new URL("../../../../database/migrations/001_guilds.sql", import.meta.url);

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
        db.exec(readFileSync(MIGRATION, "utf8"));
        db.exec("PRAGMA user_version = 1");
      } else if (version !== 1) {
        throw new Error("UNSUPPORTED_SCHEMA_VERSION");
      }
      if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("STORAGE_INTEGRITY_FAILED");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    const insert = db.prepare("INSERT INTO guilds (guild_id) VALUES (?) ON CONFLICT(guild_id) DO NOTHING");
    const find = db.prepare("SELECT guild_id FROM guilds WHERE guild_id = ?");
    return {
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
