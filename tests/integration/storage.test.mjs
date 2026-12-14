import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-storage-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const databasePath = (directory) => join(directory, "cdefensor.sqlite");

test("migration persists distinct guild IDs and reopens without data loss", (t) => {
  const directory = temporary(t);
  const ids = ["9007199254740993", "9007199254740994", "18446744073709551615"];
  let storage = openStorage(directory);
  try {
    for (const id of ids) storage.registerGuild(id);
    storage.registerGuild(ids[0]);
    assert.equal(storage.hasGuild("42"), false);
  } finally { storage.close(); }
  storage = openStorage(directory);
  try {
    for (const id of ids) assert.equal(storage.hasGuild(id), true);
  } finally { storage.close(); }
  const db = new DatabaseSync(databasePath(directory));
  try {
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 17);
    assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
    assert.equal(db.prepare("SELECT count(*) AS count FROM guilds").get().count, 3);
  } finally { db.close(); }
});

test("invalid identifiers cannot enter SQLite, including numeric coercion", (t) => {
  const storage = openStorage(temporary(t));
  try {
    for (const id of [null, 42, "0", "01", "-1", "18446744073709551616", "１２３", "1\n", "1\0", "1' OR 1=1"]) {
      assert.throws(() => storage.registerGuild(id));
    }
    assert.throws(() => storage.hasGuild(42), { message: "INVALID_GUILD_ID" });
    assert.equal(storage.hasGuild("42"), false);
  } finally { storage.close(); }
});

test("startup refuses unknown schemas and cannot migrate a busy database", (t) => {
  const directory = temporary(t);
  const db = new DatabaseSync(databasePath(directory));
  try {
    db.exec("PRAGMA journal_mode = WAL; BEGIN IMMEDIATE");
    assert.throws(() => openStorage(directory));
    db.exec("ROLLBACK");
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 0);
    db.exec("CREATE TABLE sqliteXunrelated (id INTEGER)");
    assert.throws(() => openStorage(directory), { message: "UNRECOGNIZED_DATABASE" });
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 0);
    db.exec("DROP TABLE sqliteXunrelated; PRAGMA user_version = 18");
    assert.throws(() => openStorage(directory), { message: "UNSUPPORTED_SCHEMA_VERSION" });
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 18);
    db.exec("PRAGMA user_version = 0");
  } finally { db.close(); }
  openStorage(directory).close();
});

test("storage check validates directory and fails closed on corrupt files", (t) => {
  const directory = temporary(t);
  const entry = fileURLToPath(new URL("../../apps/gateway/dist/storage-check.js", import.meta.url));
  const run = (path) => spawnSync(process.execPath, [...process.execArgv, entry], {
    env: { ...process.env, CDEFENSOR_DATA_DIR: path }, encoding: "utf8", timeout: 5000,
  });
  assert.equal(run(directory).stdout.trim(), "STORAGE_READY");
  for (const path of ["", "relative", "/"]) {
    const result = run(path);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /STORAGE_UNAVAILABLE/);
  }
  const corrupt = temporary(t);
  writeFileSync(databasePath(corrupt), "not a SQLite database");
  const result = run(corrupt);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /STORAGE_UNAVAILABLE/);
});

test("migration 016 preserves legacy member role evidence without inventing permission masks", t => {
  const directory = temporary(t), guild = "42", member = "43", role = "44";
  const observed = Date.now() - 1000, id = "00000000-0000-4000-8000-000000000001";
  const migrationDir = fileURLToPath(new URL("../../database/migrations/", import.meta.url));
  const db = new DatabaseSync(databasePath(directory));
  try {
    for (const name of readdirSync(migrationDir).filter(name => /^0(?:0[1-9]|1[0-5])_.*\.sql$/.test(name)).sort()) {
      db.exec(readFileSync(join(migrationDir, name), "utf8"));
    }
    db.prepare("INSERT INTO guilds (guild_id) VALUES (?)").run(guild);
    db.prepare(`INSERT INTO member_role_observations
      (observation_id, guild_id, member_id, role_id, joined_ms, observed_ms, policy_revision, direction)
      VALUES (?, ?, ?, ?, ?, ?, 1, 'add')`).run(id, guild, member, role, observed - 1000, observed);
    db.exec("PRAGMA user_version = 15");
  } finally { db.close(); }
  const storage = openStorage(directory);
  try {
    const row = storage.getMemberRoleObservation(guild, id);
    assert.equal(row.observation_id, id);
    assert.equal(row.role_mask, null);
    assert.equal(row.severity, "unclassified");
    assert.equal(row.observed_ms, observed);
  } finally { storage.close(); }
});

test("migration 017 retains v16 events without scheduling historical observations", t => {
  const directory = temporary(t), guild = "42";
  const migrations = fileURLToPath(new URL("../../database/migrations/", import.meta.url));
  const db = new DatabaseSync(databasePath(directory));
  try {
    for (const name of readdirSync(migrations).filter(name => /^0(?:0[1-9]|1[0-6])_.*\.sql$/.test(name)).sort()) {
      db.exec(readFileSync(join(migrations, name), "utf8"));
    }
    db.prepare("INSERT INTO guilds VALUES (?)").run(guild);
    db.prepare("INSERT INTO member_events VALUES (?, ?, '43', ?, 1, 1)")
      .run("00000000-0000-4000-8000-000000000001", guild, new Date().toISOString());
    db.exec("PRAGMA user_version = 16");
  } finally { db.close(); }
  openStorage(directory).close();
  const read = new DatabaseSync(databasePath(directory), { readOnly: true });
  try {
    assert.equal(read.prepare("PRAGMA user_version").get().user_version, 17);
    assert.equal(read.prepare("SELECT count(*) AS n FROM member_events").get().n, 1);
    assert.equal(read.prepare("SELECT count(*) AS n FROM deferred_member_observations").get().n, 0);
    assert.deepEqual(read.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { read.close(); }
});

test("startup refuses unconfirmed retention settings and releases the reservation", t => {
  const directory = temporary(t);
  const prepare = DatabaseSync.prototype.prepare;
  for (const setting of ["secure_delete", "journal_size_limit"]) {
    const mock = t.mock.method(DatabaseSync.prototype, "prepare", function (sql) {
      if (sql.startsWith("PRAGMA " + setting)) return { get: () => undefined };
      return prepare.call(this, sql);
    });
    try {
      assert.throws(() => openStorage(directory), { message: "STORAGE_RETENTION_UNAVAILABLE" });
    } finally { mock.mock.restore(); }
    openStorage(directory).close();
  }
});
