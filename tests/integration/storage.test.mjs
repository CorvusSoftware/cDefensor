import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 13);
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
    db.exec("DROP TABLE sqliteXunrelated; PRAGMA user_version = 14");
    assert.throws(() => openStorage(directory), { message: "UNSUPPORTED_SCHEMA_VERSION" });
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 14);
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
