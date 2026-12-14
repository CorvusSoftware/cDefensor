import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";

const count = 100000;
const now = Date.now();
const timestamp = new Date(now - 86400000).toISOString();

async function measure(mode) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-purge-"));
  const storage = openStorage(directory);
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    for (let i = 1; i <= 10; i++) storage.registerGuild(String(i));
    const insert = db.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, 1)");
    db.exec("BEGIN");
    for (let i = 0; i < count; i++) {
      const id = "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
      insert.run(id, String(i % 10 + 1), String(i + 1), timestamp);
    }
    db.exec("COMMIT");
    assert.equal(db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get().busy, 0);
    if (mode === "capacity") {
      storage.registerGuild("11");
      storage.setMemberPolicy("11", 1, "observe", 10, 60);
      const event = { schema_version: 1, kind: "member_joined", is_bot: false,
        event_id: "00000000-0000-4000-8000-000000100000", guild_id: "11", member_id: "1",
        occurred_at: new Date(now).toISOString() };
      const start = performance.now();
      const result = storage.recordMemberJoined(event, now);
      const elapsed = performance.now() - start;
      assert.equal(result.status, "recorded");
      const remaining = db.prepare("SELECT count(*) AS n FROM member_events").get().n;
      return { insert_ms: elapsed, purged: count + 1 - remaining };
    }
    const batched = mode === "periodic";
    const samples = [];
    const start = performance.now();
    for (;;) {
      const before = performance.now();
      const more = batched ? storage.purgeMemberEventBatch(now) : storage.purgeMemberEvents(now);
      samples.push(performance.now() - before);
      if (!more) break;
      await setImmediate();
    }
    const total = performance.now() - start;
    assert.equal(db.prepare("SELECT count(*) AS n FROM member_events").get().n, 0);
    samples.sort((a, b) => a - b);
    return { batched, calls: samples.length, total_ms: total,
      p95_call_ms: samples[Math.ceil(samples.length * 0.95) - 1], max_call_ms: samples.at(-1) };
  } finally {
    db.close();
    storage.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

console.log(JSON.stringify({ node: process.version, sqlite: process.versions.sqlite, platform: process.platform,
  arch: process.arch, count, baseline: await measure("full"), periodic: await measure("periodic"),
  capacity: await measure("capacity") }));
