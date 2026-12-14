import { Client, Events, GatewayIntentBits } from "discord.js";
import type { loadGatewayConfig } from "../configuration.js";
import { openStorage } from "../persistence/storage.js";

export function createGatewayClient(): Client {
  return new Client({ intents: [GatewayIntentBits.Guilds], shards: [0], shardCount: 1 });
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
  signal: AbortSignal,
  report: (health: Health) => void,
  readyTimeoutMs = 60_000,
  shutdownTimeoutMs = 10_000,
): Promise<void> {
  if (signal.aborted) return;
  const storage = openStorage(config.dataDirectory);
  let health: Health = "STARTING";
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish!: (failure: string | null) => void;
  const stopped = new Promise<string | null>((resolve) => { finish = resolve; });
  function stop(failure: string | null): void {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    finish(failure);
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
    setHealth("DEGRADED");
    armDeadline();
  }
  function guildCreated(guild: { id: string }): void {
    if (stopping || health !== "READY") return;
    try { storage.registerGuild(guild.id); }
    catch { stop("STORAGE_UNAVAILABLE"); }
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
    signal.addEventListener("abort", abort, { once: true });
    report("STARTING");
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
      await client.destroy();
    })(), shutdownTimeoutMs);
    storage.close();
    setHealth("STOPPED");
    if (failure) throw new Error(failure);
  } finally {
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
  }
}
