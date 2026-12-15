import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { test } from "node:test";
import { openStorage } from "../../apps/gateway/dist/persistence/storage.js";
import { handleManualTimeout } from "../../apps/gateway/dist/commands/manual-timeout.js";

const guild = "9007199254740993", owner = "10", target = "42", bot = "13";
function setup(t, reviewer = owner) {
  const directory = mkdtempSync(join(tmpdir(), "cdefensor-manual-timeout-"));
  let storage = openStorage(directory);
  t.after(() => { storage.close(); rmSync(directory, { recursive: true, force: true }); });
  const now = Date.now(), joined = new Date(now - 1000).toISOString();
  const incident = randomUUID(), event = randomUUID();
  storage.registerGuild(guild);
  storage.setMemberPolicy(guild, 1, "observe", 2, 60);
  storage.close();
  const db = new DatabaseSync(join(directory, "cdefensor.sqlite"));
  try {
    db.prepare("INSERT INTO member_events VALUES (?, ?, ?, ?, 0, 2)").run(event, guild, target, joined);
    db.prepare("INSERT INTO member_observations (incident_id, decision_id, event_id, decided_at, recommendation, reason_code, observed_members, join_threshold, window_seconds) VALUES (?, ?, ?, ?, 'review', 'RAID_THRESHOLD_EXCEEDED', 2, 2, 60)")
      .run(incident, randomUUID(), event, new Date(now).toISOString());
  } finally { db.close(); }
  storage = openStorage(directory);
  const review = storage.prepareIncidentReview(guild, incident, reviewer);
  storage.resolveIncidentReview(guild, review.action_id, reviewer, "succeeded");
  const roles = [{ id: guild, position: 0, permissions: "0" }, { id: "100", position: 3, permissions: "1099511627776" }];
  const raw = { user: { id: target }, joined_at: joined, roles: [], communication_disabled_until: null };
  const writes = [], replies = [];
  let lose = false;
  const rest = {
    async get(path, { signal }) {
      signal.throwIfAborted();
      if (path === "/guilds/" + guild) return { id: guild, owner_id: owner };
      if (path.endsWith("/roles")) return roles;
      if (path.endsWith("/" + owner)) return { user: { id: owner }, roles: [] };
      if (path.endsWith("/" + bot)) return { user: { id: bot }, roles: ["100"] };
      if (path.endsWith("/" + target)) return { ...raw };
      throw Error("unexpected route");
    },
    async patch(path, { body }) {
      assert.equal(path, "/guilds/" + guild + "/members/" + target);
      writes.push(body);
      raw.communication_disabled_until = body.communication_disabled_until;
      if (lose) throw Error("synthetic transport loss");
      return { ...raw };
    },
  };
  async function run(operation, id, options = {}) {
    replies.length = 0;
    const interaction = {
      inGuild: () => true, guildId: guild, user: { id: options.actor ?? owner }, locale: options.locale ?? "en",
      client: { user: { id: bot }, rest },
      options: { getString: name => ({ operation, id, member: operation === "prepare" ? target : options.member ?? null })[name],
        getBoolean: () => operation === "confirm" ? (options.verified ?? true) : options.verified ?? null },
      deferReply: async value => { assert.equal(value.flags, 64); },
      editReply: async value => {
        assert.deepEqual(value.allowedMentions, { parse: [] });
        replies.push(value.content);
      },
    };
    await handleManualTimeout(interaction, storage, options.disabled ? undefined : guild, new AbortController().signal, () => true);
    return replies[0];
  }
  const action = () => {
    const read = new DatabaseSync(join(directory, "cdefensor.sqlite"), { readOnly: true });
    try { return read.prepare("SELECT * FROM manual_timeouts").get(); } finally { read.close(); }
  };
  return { directory, incident, raw, rest, writes, run, action, storage: () => storage, lose: () => { lose = true; },
    close: () => storage.close(),
    restart: () => { storage.close(); storage = openStorage(directory); } };
}

test("disabled by default and non-owner or unverified command cannot dispatch", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident, { disabled: true });
  await s.run("prepare", s.incident, { actor: "11" });
  assert.equal(s.action(), undefined);
  await s.run("prepare", s.incident);
  const row = s.action();
  assert.equal(row.status, "pending");
  await s.run("confirm", row.action_id, { verified: false });
  await s.run("confirm", row.action_id, { disabled: true });
  assert.equal(s.writes.length, 0);
});

test("prepared intent survives restart, one confirmed mutation and stable result", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const row = s.action();
  s.restart();
  await s.run("prepare", s.incident);
  assert.equal(s.action().action_id, row.action_id);
  await s.run("confirm", row.action_id);
  assert.equal(s.action().status, "succeeded");
  assert.equal(s.action().resolved_by, owner);
  assert.ok(s.action().resolved_ms >= s.action().created_ms);
  assert.equal(s.writes.length, 1);
  assert.equal(s.writes[0].communication_disabled_until, s.action().requested_until);
  await s.run("confirm", row.action_id);
  assert.equal(s.writes.length, 1);
});

test("lost response remains unknown across restart; reconcile reads only, never replays", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const row = s.action();
  s.lose();
  await s.run("confirm", row.action_id);
  assert.equal(s.action().status, "unknown");
  s.restart();
  await s.run("confirm", row.action_id);
  assert.equal(s.writes.length, 1);
  await s.run("reconcile", row.action_id, { disabled: true });
  assert.equal(s.action().status, "reconciled");
  assert.equal(s.action().outcome, "MATCHED");
  assert.equal(s.action().resolved_by, owner);
  assert.equal(s.writes.length, 1);
});

test("new exemption, existing timeout, rejoin and changed policy block confirmation", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const row = s.action(), joined = s.raw.joined_at;
  s.storage().setExemption(guild, "member", target, true);
  await s.run("confirm", row.action_id);
  s.storage().setExemption(guild, "member", target, false);
  s.raw.communication_disabled_until = new Date(Date.now() + 120000).toISOString();
  await s.run("confirm", row.action_id);
  s.raw.communication_disabled_until = null;
  s.raw.joined_at = new Date().toISOString();
  await s.run("confirm", row.action_id);
  s.raw.joined_at = joined;
  s.storage().setMemberPolicy(guild, 2, "disabled", 2, 60);
  await s.run("confirm", row.action_id);
  assert.equal(s.writes.length, 0);
  assert.equal(s.action().status, "pending");
});

test("claim without effect is durable unknown and does not expire with incident source", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const row = s.action();
  s.storage().claimManualTimeout(guild, row.action_id, owner, Date.now());
  s.restart();
  await s.run("confirm", row.action_id);
  assert.equal(s.writes.length, 0);
  const future = Date.now() + 86400001;
  s.storage().purgeMemberEvents(future);
  s.storage().purgeManualTimeouts(future);
  assert.equal(s.action().status, "unknown");
});

test("expired pending action cannot dispatch and terminal history is retained from resolution", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const row = s.action();
  const expired = row.created_ms + 120001;
  s.storage().purgeManualTimeouts(expired);
  assert.equal(s.action().status, "failed");
  assert.equal(s.action().outcome, "EXPIRED");
  assert.equal(s.action().resolved_by, null);
  assert.equal(s.action().resolved_ms, expired);
  await s.run("confirm", row.action_id);
  assert.equal(s.writes.length, 0);
  s.storage().purgeManualTimeouts(expired + 86400000);
  assert.equal(s.action().status, "failed");
  s.storage().purgeManualTimeouts(expired + 86400001);
  assert.equal(s.action(), undefined);
});

test("owner can recover a lost action ID after incident expiry, even with execution disabled", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const row = s.action();
  s.storage().claimManualTimeout(guild, row.action_id, owner, Date.now());
  s.storage().purgeMemberEvents(Date.now() + 86400001);
  s.restart();
  assert.match(await s.run("list", null, { disabled: true }), new RegExp(row.action_id));
  assert.doesNotMatch(await s.run("list", null, { actor: "11" }), new RegExp(row.action_id));
  assert.match(await s.run("status", row.action_id, { disabled: true }), /Requested until/);
  assert.equal(s.writes.length, 0);
});

test("recovery listing is bounded, cursor-scoped and includes only unresolved rows", async t => {
  const s = setup(t);
  s.close();
  const db = new DatabaseSync(join(s.directory, "cdefensor.sqlite"));
  const other = "9007199254740994", now = Date.now();
  const ids = [];
  let foreign;
  try {
    db.prepare("INSERT INTO guilds VALUES (?)").run(other);
    const insert = db.prepare(`
      INSERT INTO manual_timeouts (action_id, incident_id, guild_id, member_id, joined_at,
        policy_revision, prepared_by, created_ms, status, requested_until)
      VALUES (?, ?, ?, ?, ?, 2, ?, ?, ?, ?)
    `);
    for (let i = 0; i < 7; i++) {
      const id = randomUUID();
      ids.push(id);
      insert.run(id, randomUUID(), guild, String(100 + i), s.raw.joined_at, owner, now - 1000 + i,
        "unknown", new Date(now + 60000).toISOString());
    }
    const pending = randomUUID();
    ids.push(pending);
    insert.run(pending, randomUUID(), guild, "200", s.raw.joined_at, owner, now, "pending", null);
    insert.run(randomUUID(), randomUUID(), guild, "201", s.raw.joined_at, owner, now - 120001, "pending", null);
    foreign = randomUUID();
    insert.run(foreign, randomUUID(), other, "123", s.raw.joined_at, owner, now, "pending", null);
  } finally { db.close(); }
  s.restart();
  const first = s.storage().listUnresolvedTimeouts(guild, null);
  assert.deepEqual(first.actions.map(x => x.action_id), ids.slice(0, 5));
  assert.equal(first.next_cursor, ids[4]);
  const second = s.storage().listUnresolvedTimeouts(guild, first.next_cursor);
  assert.deepEqual(second.actions.map(x => x.action_id), ids.slice(5));
  assert.equal(second.next_cursor, null);
  assert.throws(() => s.storage().listUnresolvedTimeouts(guild, foreign), { message: "TIMEOUT_UNAVAILABLE" });
  assert.doesNotMatch(await s.run("list", foreign), new RegExp(foreign));
});

const childSource = `
  import assert from "node:assert/strict";
  import { writeFileSync } from "node:fs";
  const [storageUrl, executorUrl, directory, actionId, mode, marker] = process.argv.slice(1);
  const { openStorage } = await import(storageUrl);
  const { executeManualTimeout } = await import(executorUrl);
  const storage = openStorage(directory);
  const guild = "9007199254740993", owner = "10", target = "42", bot = "13";
  const row = storage.getManualTimeout(guild, actionId);
  const raw = { user: { id: target }, joined_at: row.joined_at, roles: [], communication_disabled_until: null };
  const rest = {
    async get(path, { signal }) {
      signal.throwIfAborted();
      if (path === "/guilds/" + guild) return { id: guild, owner_id: owner };
      if (path.endsWith("/roles")) return [{ id: guild, position: 0, permissions: "0" },
        { id: "100", position: 3, permissions: "1099511627776" }];
      if (path.endsWith("/" + owner)) return { user: { id: owner }, roles: [] };
      if (path.endsWith("/" + bot)) return { user: { id: bot }, roles: ["100"] };
      if (path.endsWith("/" + target)) return { ...raw };
      throw Error("unexpected route");
    },
    async patch(path, { body }) {
      assert.equal(path, "/guilds/" + guild + "/members/" + target);
      assert.equal(storage.getManualTimeout(guild, actionId).status, "unknown");
      if (mode === "after") writeFileSync(marker, body.communication_disabled_until);
      process.kill(process.pid, "SIGKILL");
    },
  };
  await executeManualTimeout(rest, storage, row, owner, bot, new AbortController().signal, () => true);
  throw Error("expected SIGKILL");
`;

for (const mode of ["before", "after"]) {
  test("SIGKILL " + mode + " simulated external effect leaves unknown and never replays", async t => {
    const s = setup(t);
    await s.run("prepare", s.incident);
    const row = s.action(), marker = join(s.directory, "simulated-effect");
    s.close();
    const child = spawnSync(process.execPath, [...process.execArgv, "--input-type=module", "-e", childSource,
      new URL("../../apps/gateway/dist/persistence/storage.js", import.meta.url).href,
      new URL("../../apps/gateway/dist/enforcement/manual-timeout.js", import.meta.url).href,
      s.directory, row.action_id, mode, marker], { encoding: "utf8", timeout: 10000 });
    assert.equal(child.signal, "SIGKILL", child.stderr);
    s.restart();
    const unknown = s.action();
    assert.equal(unknown.status, "unknown");
    assert.equal(unknown.action_id, row.action_id);
    assert.equal(existsSync(marker), mode === "after");
    if (mode === "after") s.raw.communication_disabled_until = readFileSync(marker, "utf8");
    await s.run("confirm", row.action_id);
    assert.equal(s.writes.length, 0);
    await s.run("reconcile", row.action_id);
    if (mode === "after") {
      assert.equal(s.action().status, "reconciled");
      assert.equal(s.action().outcome, "MATCHED");
    } else {
      assert.equal(s.action().status, "unknown");
      t.mock.method(Date, "now", () => Date.parse(unknown.requested_until) + 60001);
      await s.run("reconcile", row.action_id);
      assert.equal(s.action().status, "reconciled");
      assert.equal(s.action().outcome, "UNCONFIRMED");
    }
    assert.equal(s.writes.length, 0);
  });
}

test("reconciliation keeps conflicting observations unknown even after expiry", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const id = s.action().action_id;
  s.lose();
  await s.run("confirm", id);
  const saved = s.action();
  const get = s.rest.get;
  const rejoined = new Date(Date.parse(saved.joined_at) + 1000).toISOString();
  t.mock.method(Date, "now", () => Date.parse(saved.requested_until) + 60000);
  for (const change of [{ communication_disabled_until: null }, { roles: ["100"] },
    { joined_at: rejoined }, { user: { id: "77" } }, { joined_at: "invalid" }]) {
    let reads = 0;
    s.rest.get = async (path, options) => {
      const row = await get(path, options);
      return path.endsWith("/" + target) && ++reads === 2 ? { ...row, ...change } : row;
    };
    assert.match(await s.run("reconcile", id), /denied/);
    assert.deepEqual(s.action(), saved);
  }
  s.rest.get = get;
  s.raw.joined_at = rejoined;
  await s.run("reconcile", id);
  assert.equal(s.action().outcome, "UNCONFIRMED");
  assert.equal(s.writes.length, 1);
});

test("crossing the grace deadline during owner verification requires fresh observations", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const id = s.action().action_id;
  s.lose();
  await s.run("confirm", id);
  const saved = s.action();
  s.raw.communication_disabled_until = null;
  const deadline = Date.parse(saved.requested_until) + 60000;
  let now = deadline - 1;
  t.mock.method(Date, "now", () => now);
  const get = s.rest.get;
  let reads = 0;
  s.rest.get = async (path, options) => {
    if (path.endsWith("/" + target)) reads++;
    if (path === "/guilds/" + guild && reads === 2) now = deadline;
    return get(path, options);
  };
  await s.run("reconcile", id);
  assert.equal(now, deadline);
  assert.deepEqual(s.action(), saved);
  await s.run("reconcile", id);
  assert.equal(s.action().outcome, "UNCONFIRMED");
  assert.equal(s.writes.length, 1);
});

test("only two Unknown Member responses establish absence after the grace period", async t => {
  const require = createRequire(new URL("../../apps/gateway/package.json", import.meta.url));
  const { DiscordAPIError, RESTJSONErrorCodes } = require("discord.js");
  const s = setup(t);
  await s.run("prepare", s.incident);
  const id = s.action().action_id;
  s.lose();
  await s.run("confirm", id);
  const saved = s.action();
  const get = s.rest.get;
  const missing = RESTJSONErrorCodes.UnknownMember;
  let codes = [missing, missing];
  s.rest.get = async (path, options) => {
    if (path.endsWith("/" + target)) {
      const code = codes.shift();
      if (code) throw new DiscordAPIError({ message: "missing", code }, code, 404, "GET", path, {});
    }
    return get(path, options);
  };
  const deadline = Date.parse(saved.requested_until) + 60000;
  let now = deadline - 1;
  t.mock.method(Date, "now", () => now);
  await s.run("reconcile", id);
  assert.deepEqual(s.action(), saved);
  now = deadline;
  for (codes of [[missing, null], [null, missing], [RESTJSONErrorCodes.UnknownGuild, missing]]) {
    assert.match(await s.run("reconcile", id), /denied/);
    assert.deepEqual(s.action(), saved);
  }
  codes = [missing, missing];
  await s.run("reconcile", id);
  assert.equal(codes.length, 0);
  assert.equal(s.action().outcome, "UNCONFIRMED");
  assert.equal(s.writes.length, 1);
});

test("administrative timeout change after lost response is never overwritten by reconciliation", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  s.lose();
  const id = s.action().action_id;
  await s.run("confirm", id);
  const requested = Date.parse(s.action().requested_until);
  const adminUntil = new Date(requested + 3600000).toISOString();
  s.raw.communication_disabled_until = adminUntil;
  await s.run("reconcile", id);
  assert.equal(s.action().status, "unknown");
  t.mock.method(Date, "now", () => requested + 60001);
  await s.run("reconcile", id);
  assert.equal(s.action().status, "reconciled");
  assert.equal(s.action().outcome, "UNCONFIRMED");
  assert.equal(s.raw.communication_disabled_until, adminUntil);
  assert.equal(s.writes.length, 1);
});

test("a successor cannot use the former owner's acknowledgement, even for an existing intent", async t => {
  const s = setup(t, "11");
  await s.run("prepare", s.incident);
  assert.equal(s.action(), undefined);
  assert.throws(() => s.storage().prepareManualTimeout(guild, s.incident, owner, null, Date.now()));
  // Simulate an intent saved by the old implementation before upgrade.
  const db = new DatabaseSync(join(s.directory, "cdefensor.sqlite"));
  const id = randomUUID();
  try {
    db.prepare(`INSERT INTO manual_timeouts (action_id, incident_id, guild_id, member_id, joined_at,
      policy_revision, prepared_by, created_ms, status) VALUES (?, ?, ?, ?, ?, 2, ?, ?, 'pending')`)
      .run(id, s.incident, guild, target, s.raw.joined_at, owner, Date.now());
  } finally { db.close(); }
  await s.run("confirm", id);
  assert.equal(s.action().status, "pending");
  assert.deepEqual(s.writes, []);
});

test("before purge an expired timeout intent is neither offered nor dispatched", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const { action_id: id, created_ms } = s.action();
  let time = created_ms + 120000;
  t.mock.method(Date, "now", () => time);
  assert.match(await s.run("status", id), /Awaiting confirmation/);
  time++;
  for (const op of ["status", "confirm", "reconcile", "prepare"]) {
    assert.doesNotMatch(await s.run(op, op === "prepare" ? s.incident : id), /Awaiting confirmation/);
  }
  assert.deepEqual(s.writes, []);
});

test("before purge timeout status respects resolution retention and preserves unknown outcomes", async t => {
  const s = setup(t), uncertain = setup(t);
  uncertain.lose();
  for (const item of [s, uncertain]) {
    await item.run("prepare", item.incident);
    await item.run("confirm", item.action().action_id);
  }
  const { action_id: id, resolved_ms } = s.action();
  let time = resolved_ms + 86400000;
  t.mock.method(Date, "now", () => time);
  assert.ok((await s.run("status", id)).includes(id));
  time++;
  assert.ok(!(await s.run("status", id)).includes(id));
  assert.equal(s.action().status, "succeeded");
  assert.match(await uncertain.run("status", uncertain.action().action_id), /Unknown outcome/);
});

test("compare observes an unknown timeout after restart without disclosing the target or replaying", async t => {
  const definition = JSON.parse(readFileSync(new URL("../../apps/gateway/src/commands/cdefensor-timeout.json", import.meta.url), "utf8"));
  assert.ok(definition.options[0].choices.some(choice => choice.value === "compare"));
  const s = setup(t);
  await s.run("prepare", s.incident);
  const id = s.action().action_id;
  assert.match(await s.run("compare", id), /denied/);
  s.lose();
  await s.run("confirm", id);
  const saved = s.action();
  s.restart();
  s.storage().purgeMemberEvents(Date.now() + 86400000);
  const reply = await s.run("compare", id, { disabled: true });
  assert.equal(reply, [id, "Requested expiry observed",
    "Read only. Outcome still unknown. An expiry does not prove who set it."].join("\n"));
  s.raw.communication_disabled_until = null;
  assert.match(await s.run("compare", id, { locale: "fr" }), /État initial observé/);
  const admin = new Date(Date.parse(saved.requested_until) + 3600000).toISOString();
  s.raw.communication_disabled_until = admin;
  assert.match(await s.run("compare", id, { locale: "de" }), /Abweichendes Ende/);
  assert.equal(s.raw.communication_disabled_until, admin);
  assert.deepEqual(s.action(), saved);
  assert.equal(s.writes.length, 1);
});

test("compare distinguishes a cleared expiry from the prior expired value without resolving", async t => {
  const s = setup(t);
  s.raw.communication_disabled_until = new Date(Date.now() - 500).toISOString();
  await s.run("prepare", s.incident);
  const id = s.action().action_id;
  s.lose();
  await s.run("confirm", id);
  const saved = s.action();
  t.mock.method(Date, "now", () => Date.parse(saved.requested_until) + 60001);
  s.raw.communication_disabled_until = null;
  assert.match(await s.run("compare", id), /No expiry returned/);
  assert.deepEqual(s.action(), saved);
  await s.run("reconcile", id);
  assert.equal(s.action().status, "reconciled");
  assert.match(await s.run("compare", id), /denied/);
  assert.equal(s.writes.length, 1);
});

test("compare refuses invalid options, unstable evidence, rejoin and ownership transfer", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const id = s.action().action_id;
  s.lose();
  await s.run("confirm", id);
  const saved = s.action();
  for (const options of [{ actor: "11" }, { member: target }, { verified: true }, { verified: false }]) {
    assert.match(await s.run("compare", id, options), /denied/);
  }
  const get = s.rest.get;
  for (const change of [{ communication_disabled_until: null }, { roles: ["100"] },
    { joined_at: new Date(Date.parse(saved.joined_at) + 1).toISOString() }, { user: { id: "77" } },
    { communication_disabled_until: "invalid" }, { owner_id: "11" }]) {
    let calls = 0;
    s.rest.get = async (path, options) => {
      const row = await get(path, options);
      return ++calls === (change.owner_id ? 4 : 3) ? { ...row, ...change } : row;
    };
    assert.equal(await s.run("compare", id), "Action unavailable or denied.");
  }
  assert.deepEqual(s.action(), saved);
  assert.equal(s.writes.length, 1);
});

test("compare rejects calendar rollover and accepts Discord offsets and microseconds", async t => {
  t.mock.method(Date, "now", () => Date.parse("2026-03-01T10:00:00.000Z"));
  const s = setup(t);
  await s.run("prepare", s.incident);
  const id = s.action().action_id;
  s.lose();
  await s.run("confirm", id);
  const saved = s.action();
  s.raw.communication_disabled_until = "2026-02-29T10:01:00.000Z";
  assert.match(await s.run("compare", id), /denied/);
  s.raw.communication_disabled_until = "2026-03-01T11:01:00.000000+01:00";
  s.raw.joined_at = "2026-02-29T09:59:59.000Z";
  assert.match(await s.run("compare", id), /denied/);
  s.raw.joined_at = "2026-03-01T09:59:59.000000+00:00";
  assert.match(await s.run("compare", id), /Requested expiry observed/);
  assert.deepEqual(s.action(), saved);
  assert.equal(s.writes.length, 1);
});

for (const stage of ["prepare", "confirm"]) {
  test(stage + " refuses changed role permissions, hierarchy or bot membership before a timeout", async t => {
    const s = setup(t);
    s.raw.roles = ["101"];
    let change = "none", reads = 0;
    const get = s.rest.get;
    s.rest.get = async (path, options) => {
      const row = await get(path, options);
      if (path.endsWith("/roles")) {
        reads++;
        const roles = [...structuredClone(row), { id: "101", position: 1, permissions: "0" },
          { id: "102", position: 4, permissions: "1099511627776" }];
        if (reads === 2) {
          if (change === "permission") roles[1].permissions = "0";
          if (change === "admin") roles[2].permissions = "8";
          if (change === "position") roles[2].position = 5;
          if (change === "mask") roles[2].permissions = "1024";
        }
        return roles;
      }
      if (path.endsWith("/" + bot) && reads === 2 && change === "bot") return { ...row, roles: ["102"] };
      return row;
    };
    if (stage === "confirm") await s.run("prepare", s.incident);
    const before = s.action();
    const id = stage === "confirm" ? before.action_id : s.incident;
    for (change of ["permission", "admin", "position", "mask", "bot"]) {
      reads = 0;
      assert.match(await s.run(stage, id), /denied/, change);
      assert.deepEqual(s.action(), before);
      assert.equal(s.writes.length, 0);
    }
    change = "none";
    reads = 0;
    await s.run(stage, id);
    assert.equal(s.action().status, stage === "confirm" ? "succeeded" : "pending");
    assert.equal(s.writes.length, stage === "confirm" ? 1 : 0);
  });
}

test("an exemption added during the final member read prevents timeout dispatch", async t => {
  const s = setup(t);
  await s.run("prepare", s.incident);
  const pending = s.action();
  const get = s.rest.get;
  let reads = 0;
  s.rest.get = async (path, options) => {
    const row = await get(path, options);
    if (path.endsWith("/" + target) && ++reads === 3) {
      s.storage().setExemption(guild, "member", target, true);
    }
    return row;
  };
  assert.match(await s.run("confirm", pending.action_id), /denied/);
  assert.equal(reads, 3);
  assert.deepEqual(s.action(), pending);
  assert.equal(s.writes.length, 0);
});
