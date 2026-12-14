import { Client, Events, GatewayIntentBits } from "discord.js";
import type { GuildMember, Interaction, Role } from "discord.js";
import { handleAccess } from "../commands/access.js";
import { handleExemptions } from "../commands/exemptions.js";
import { handlePolicy } from "../commands/policy.js";
import { handleBotPolicy } from "../commands/bot-policy.js";
import { handleIncidents } from "../commands/incidents.js";
import { handleManualTimeout } from "../commands/manual-timeout.js";
import { handleQuarantinePreview } from "../commands/quarantine-preview.js";
import { handleQuarantineAction } from "../commands/quarantine-action.js";
import { handleActionAudit } from "../commands/action-audit.js";
import { handleRoleAudit } from "../commands/role-audit.js";
import { normalizeMemberJoined } from "./member-joined.js";
import { validateMemberJoined } from "../orchestration/guard.js";
import type { Guard } from "../orchestration/guard.js";
import type { loadGatewayConfig } from "../configuration.js";
import { openStorage } from "../persistence/storage.js";
import { isSnowflake } from "../identifiers.js";

export function createGatewayClient(): Client {
  return new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers], shards: [0], shardCount: 1,
    rest: { retries: 0, rejectOnRateLimit: (data) => ["PATCH", "PUT", "DELETE"].includes(data.method.toUpperCase()) } });
}

// discord.js 14.28.1 filters uncached IDs out of roles.cache. Validate the
// original membership snapshot and skip observation if its shape changes.
function memberRoleIds(member: GuildMember): Set<string> | undefined {
  const ids: unknown = Reflect.get(member, "_roles");
  if (!Array.isArray(ids) || ids.length > 250) return;
  const roles = new Set<string>();
  for (const id of ids) {
    if (!isSnowflake(id) || id === member.guild.id || roles.has(id)) return;
    roles.add(id);
  }
  if (member.roles.cache.get(member.guild.id)?.id !== member.guild.id) return;
  return roles;
}

type Health = "STARTING" | "READY" | "DEGRADED" | "STOPPING" | "STOPPED";

async function within<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("GATEWAY_SHUTDOWN_TIMEOUT")), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// The caller owns the process and must terminate it if shutdown cannot be confirmed.
export async function runGateway(
  config: ReturnType<typeof loadGatewayConfig>,
  client: Client,
  guard: Guard,
  signal: AbortSignal,
  report: (health: Health) => void,
  readyTimeoutMs = 60_000,
  shutdownTimeoutMs = 10_000,
): Promise<void> {
  if (signal.aborted) return;
  const storage = openStorage(config.dataDirectory);
  let health: Health = "STARTING";
  let stopping = false;
  let observationTimer: ReturnType<typeof setInterval> | undefined;
  let retentionTimer: ReturnType<typeof setInterval> | undefined;
  let purgeTask: ReturnType<typeof setImmediate> | undefined;
  let accessTask: Promise<void> | undefined;
  let nextAuditAt = 0;
  let accessAbort: AbortController | undefined;
  const pending: ReturnType<typeof normalizeMemberJoined>[] = [];
  let scheduled: ReturnType<typeof setImmediate> | undefined;
  let catchUp: ReturnType<typeof setImmediate> | undefined;
  function clearPending(): void {
    clearImmediate(catchUp);
    catchUp = undefined;
    clearImmediate(scheduled);
    scheduled = undefined;
    pending.length = 0;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish!: (failure: string | null) => void;
  const stopped = new Promise<string | null>((resolve) => { finish = resolve; });
  function stop(failure: string | null): void {
    if (stopping) return;
    stopping = true;
    clearInterval(retentionTimer);
    clearImmediate(purgeTask);
    clearInterval(observationTimer);
    accessAbort?.abort();
    clearPending();
    clearTimeout(timer);
    finish(failure);
  }
  function purgeMembers(now: number): void {
    purgeTask = undefined;
    if (stopping) return;
    try {
      if (storage.purgeMemberEventBatch(now)) purgeTask = setImmediate(purgeMembers, now);
    } catch { setHealth("DEGRADED"); stop("STORAGE_UNAVAILABLE"); }
  }
  function setHealth(next: Health): void {
    if (health === next) return;
    health = next;
    report(next);
  }
  function armDeadline(): void {
    timer ??= setTimeout(() => stop("DISCORD_READY_TIMEOUT"), readyTimeoutMs);
  }
  function ready(): void {
    if (stopping || !client.isReady()) return;
    try {
      if (client.guilds.cache.size > 2500) throw new Error("GUILD_LIMIT");
      for (const id of client.guilds.cache.keys()) storage.registerGuild(id);
      clearTimeout(timer);
      timer = undefined;
      setHealth("READY");
    } catch {
      stop("STORAGE_UNAVAILABLE");
    }
  }
  function degraded(): void {
    if (stopping) return;
    accessAbort?.abort();
    clearPending();
    setHealth("DEGRADED");
    armDeadline();
  }
  function guildCreated(guild: { id: string }): void {
    if (stopping || health !== "READY") return;
    try { storage.registerGuild(guild.id); }
    catch { stop("STORAGE_UNAVAILABLE"); }
  }
  function drainDue(): void {
    if (catchUp || stopping || health !== "READY" || !client.isReady()) return;
    try {
      if (storage.processDueMemberObservations(guard)) {
        catchUp = setImmediate(() => {
          catchUp = undefined;
          drainDue();
        });
      }
    } catch {
      setHealth("DEGRADED");
      stop("MEMBER_EVENT_REJECTED");
    }
  }
  function drain(): void {
    scheduled = undefined;
    if (stopping || health !== "READY") return;
    for (let count = 0; count < 16; count++) {
      const event = pending.shift();
      if (!event) break;
      try {
        if (!client.guilds.cache.get(event.guild_id)?.available || !storage.hasGuild(event.guild_id)) {
          throw new Error("EVENT_CONTEXT_UNAVAILABLE");
        }
        // Persist the validated event and any review proposal atomically, never a sanction.
        validateMemberJoined(guard, event);
        storage.recordMemberObservation(event, guard);
      } catch {
        setHealth("DEGRADED");
        stop("MEMBER_EVENT_REJECTED");
        return;
      }
    }
    if (pending.length) scheduled = setImmediate(drain);
  }
  function memberJoined(member: GuildMember): void {
    if (stopping || health !== "READY") return;
    if (pending.length >= 256) {
      setHealth("DEGRADED");
      stop("MEMBER_QUEUE_OVERFLOW");
      return;
    }
    try {
      pending.push(normalizeMemberJoined(member));
      scheduled ??= setImmediate(drain);
    } catch {
      setHealth("DEGRADED");
      stop("MEMBER_EVENT_REJECTED");
    }
  }
  function roleUpdated(previous: Role, next: Role): void {
    if (stopping || health !== "READY" || !client.isReady()) return;
    const guildId = next.guild.id;
    if (previous.guild.id !== guildId || previous.id !== next.id ||
        !client.guilds.cache.get(guildId)?.available || !storage.hasGuild(guildId)) return;
    if (typeof previous.permissions.bitfield !== "bigint" || typeof next.permissions.bitfield !== "bigint") return;
    try {
      storage.recordRolePermissionChange(guildId, next.id, previous.permissions.bitfield.toString(), next.permissions.bitfield.toString(),
        (before, after) => guard.classifyRolePermissionChange(before, after));
    } catch { setHealth("DEGRADED"); stop("ROLE_OBSERVATION_REJECTED"); }
  }
  function memberUpdated(previous: GuildMember | import("discord.js").PartialGuildMember, next: GuildMember): void {
    if (stopping || health !== "READY" || !client.isReady() || previous.partial || next.partial) return;
    const guildId = next.guild.id;
    if (previous.guild.id !== guildId || previous.id !== next.id ||
        previous.joinedTimestamp === null || previous.joinedTimestamp !== next.joinedTimestamp ||
        !client.guilds.cache.get(guildId)?.available || !storage.hasGuild(guildId)) return;
    try {
      const oldRoles = memberRoleIds(previous), newRoles = memberRoleIds(next);
      if (!oldRoles || !newRoles) return;
      const added = [...newRoles].filter(id => !oldRoles.has(id));
      const removed = [...oldRoles].filter(id => !newRoles.has(id));
      if (added.length + removed.length !== 1) return;
      const role = added[0] ?? removed[0];
      if (!role || role === guildId) return;
      const direction = added.length === 1 ? "add" : "remove";
      const addedRole = direction === "add" ? next.roles.cache.get(role) : undefined;
      const mask = addedRole?.permissions?.bitfield;
      const evidence = addedRole?.id === role && addedRole.guild?.id === guildId &&
        typeof mask === "bigint" && mask >= 0n && mask <= 18446744073709551615n
        ? { mask: mask.toString(), classify: (before: string, after: string) => guard.classifyRolePermissionChange(before, after) }
        : undefined;
      storage.recordMemberRoleChange(guildId, next.id, role, previous.joinedTimestamp,
        direction, Date.now(), evidence);
    } catch { setHealth("DEGRADED"); stop("ROLE_OBSERVATION_REJECTED"); }
  }
  function interactionCreated(interaction: Interaction): void {
    if (stopping || health !== "READY" || accessTask || !interaction.isChatInputCommand() ||
        !["cdefensor-access", "cdefensor-exemptions", "cdefensor-policy", "cdefensor-incidents", "cdefensor-timeout", "cdefensor-quarantine-preview", "cdefensor-quarantine", "cdefensor-audit", "cdefensor-bots", "cdefensor-role-audit"].includes(interaction.commandName) || !interaction.guildId) return;
    const guildId = interaction.guildId;
    const current = () => !stopping && health === "READY" && client.isReady() &&
      client.guilds.cache.get(guildId)?.available === true && storage.hasGuild(guildId);
    if (!current()) return;
    let audit = interaction.commandName === "cdefensor-audit" || interaction.commandName === "cdefensor-role-audit";
    if (interaction.commandName === "cdefensor-incidents") {
      try { audit = interaction.options.getString("operation", true) === "audit"; }
      catch { return; }
    }
    if (audit) {
      const now = performance.now();
      if (now < nextAuditAt) return;
      nextAuditAt = now + 1000;
    }
    const controller = new AbortController();
    accessAbort = controller;
    const task = interaction.commandName === "cdefensor-access" ?
      handleAccess(interaction, storage, controller.signal, current) :
      interaction.commandName === "cdefensor-exemptions" ?
        handleExemptions(interaction, storage, controller.signal, current) :
        interaction.commandName === "cdefensor-policy" ?
          handlePolicy(interaction, storage, controller.signal, current) :
          interaction.commandName === "cdefensor-incidents" ?
            handleIncidents(interaction, storage, controller.signal, current) :
            interaction.commandName === "cdefensor-timeout" ?
              handleManualTimeout(interaction, storage, config.manualTimeoutGuild, controller.signal, current) :
              interaction.commandName === "cdefensor-quarantine-preview" ?
                handleQuarantinePreview(interaction, storage, controller.signal, current) :
                interaction.commandName === "cdefensor-quarantine" ?
                  handleQuarantineAction(interaction, storage, config.manualQuarantineGuild, controller.signal, current) :
                  interaction.commandName === "cdefensor-bots" ?
                    handleBotPolicy(interaction, storage, controller.signal, current) :
                    interaction.commandName === "cdefensor-role-audit" ?
                      handleRoleAudit(interaction, storage, controller.signal, current, guard) :
                      handleActionAudit(interaction, storage, controller.signal, current);
    accessTask = task
      .catch(() => { /* An interaction failure cannot authorize an action. */ })
      .finally(() => { accessTask = undefined; accessAbort = undefined; });
  }
  const abort = () => stop(null);
  const invalidated = () => stop("DISCORD_INVALIDATED");
  let login: Promise<unknown> | undefined;
  try {
    client.on(Events.ClientReady, ready);
    client.on(Events.ShardResume, ready);
    client.on(Events.ShardReady, ready);
    client.on(Events.ShardReconnecting, degraded);
    client.on(Events.ShardDisconnect, degraded);
    client.on(Events.ShardError, degraded);
    client.on(Events.Error, degraded);
    client.on(Events.Invalidated, invalidated);
    client.on(Events.GuildCreate, guildCreated);
    client.on(Events.GuildMemberAdd, memberJoined);
    client.on(Events.GuildRoleUpdate, roleUpdated);
    client.on(Events.GuildMemberUpdate, memberUpdated);
    client.on(Events.InteractionCreate, interactionCreated);
    signal.addEventListener("abort", abort, { once: true });
    report("STARTING");
    observationTimer = setInterval(drainDue, 100);
    retentionTimer = setInterval(() => {
      try {
        storage.purgeManualTimeouts();
        storage.purgeQuarantinePlans();
        storage.purgeQuarantineActions();
        storage.purgeRoleObservations();
        if (!purgeTask) purgeMembers(Date.now());
      }
      catch { setHealth("DEGRADED"); stop("STORAGE_UNAVAILABLE"); }
    }, 60_000);
    if (signal.aborted) stop(null);
    if (!stopping) {
      armDeadline();
      login = client.login(config.token).catch(() => { stop("DISCORD_LOGIN_FAILED"); });
    }
    const failure = await stopped;
    setHealth("STOPPING");
    // Login may still create a connection. Wait for it before destroy; on timeout
    // the owning process must exit without releasing the storage reservation.
    await within((async () => {
      await login;
      await accessTask;
      await client.destroy();
    })(), shutdownTimeoutMs);
    storage.close();
    setHealth("STOPPED");
    if (failure) throw new Error(failure);
  } finally {
    clearInterval(retentionTimer);
    clearImmediate(purgeTask);
    clearInterval(observationTimer);
    clearPending();
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    // Keep an error listener on the owned client to absorb late library errors.
    client.off(Events.ClientReady, ready);
    client.off(Events.ShardResume, ready);
    client.off(Events.ShardReady, ready);
    client.off(Events.ShardReconnecting, degraded);
    client.off(Events.ShardDisconnect, degraded);
    client.off(Events.ShardError, degraded);
    client.off(Events.Invalidated, invalidated);
    client.off(Events.GuildCreate, guildCreated);
    client.off(Events.GuildMemberAdd, memberJoined);
    client.off(Events.GuildRoleUpdate, roleUpdated);
    client.off(Events.GuildMemberUpdate, memberUpdated);
    client.off(Events.InteractionCreate, interactionCreated);
  }
}
