import { DiscordAPIError, Routes } from "discord.js";
import type { REST } from "discord.js";
import type { openStorage } from "../persistence/storage.js";
import type { QuarantineAction } from "../persistence/quarantine-actions.js";
import { inspectQuarantinePreview, previewSendRestriction, sameOverwrite } from "./quarantine-preview.js";
import type { Overwrite } from "./quarantine-preview.js";

type Storage = ReturnType<typeof openStorage>;

async function writeAndVerify(rest: REST, storage: Storage, row: QuarantineAction, actor: string,
  desired: Overwrite, signal: AbortSignal) {
  const applying = row.status === "apply_unknown";
  try {
    const route = Routes.channelPermission(row.channel_id, row.member_id);
    const reason = "Owner-confirmed individual restriction " + row.action_id;
    if (desired === null) await rest.delete(route, { signal, reason });
    else await rest.put(route, { signal, reason, body: { type: 1, ...desired } });
  } catch (error) {
    if (applying && error instanceof DiscordAPIError && [400, 401, 403, 404].includes(error.status)) {
      return storage.finishQuarantineAction(row.guild_id, row.action_id, actor, "failed");
    }
    return row;
  }
  try {
    const raw = await rest.get(Routes.channel(row.channel_id), { signal });
    signal.throwIfAborted();
    if (typeof raw !== "object" || raw === null || !("parent_id" in raw) || raw.parent_id !== null ||
        !sameOverwrite(previewSendRestriction(raw, row.guild_id, row.channel_id, row.member_id).before, desired)) return row;
  } catch { return row; }
  return storage.finishQuarantineAction(row.guild_id, row.action_id, actor, applying ? "applied" : "released");
}

export async function applyQuarantine(rest: REST, storage: Storage, guildId: string, id: string,
  actor: string, bot: string, signal: AbortSignal, current: () => boolean) {
  const existing = storage.getQuarantineAction(guildId, id);
  if (existing) return existing;
  const saved = storage.getQuarantinePlan(guildId, id);
  if (saved.prepared_by !== actor || saved.joined_at === null || saved.policy_revision === null) {
    throw new Error("QUARANTINE_DENIED");
  }
  const live = await inspectQuarantinePreview(rest, guildId, saved.channel_id, saved.member_id, actor, bot, signal,
    (roles, admin, canEdit) => {
      if (admin || !canEdit || storage.hasExemption(guildId, "channel", saved.channel_id) ||
          storage.hasExemption(guildId, "member", saved.member_id) ||
          roles.some(role => storage.hasExemption(guildId, "role", role))) throw new Error("QUARANTINE_DENIED");
    }, true);
  signal.throwIfAborted();
  if (!current() || !live.rootChannel || live.joinedAt !== saved.joined_at ||
      !live.targetCanSend || live.targetCanSendAfter || !sameOverwrite(live.before, saved.before)) {
    throw new Error("QUARANTINE_CONTEXT_CHANGED");
  }
  const row = storage.claimQuarantineAction(guildId, id, actor);
  return writeAndVerify(rest, storage, row, actor, row.planned, signal);
}

export async function reviewQuarantine(rest: REST, storage: Storage, row: QuarantineAction, actor: string,
  bot: string, release: boolean, verified: boolean, signal: AbortSignal, current: () => boolean) {
  if (!["apply_unknown", "applied", "release_unknown"].includes(row.status)) return { row, observation: null };
  const live = await inspectQuarantinePreview(rest, row.guild_id, row.channel_id, row.member_id, actor, bot, signal, undefined, true);
  signal.throwIfAborted();
  if (!current() || !live.rootChannel || live.joinedAt !== row.joined_at) throw new Error("QUARANTINE_CONTEXT_CHANGED");
  if (sameOverwrite(live.before, row.before)) {
    // A read just after a transport failure cannot exclude a late external effect.
    if (row.status !== "applied" && (release || !verified || Date.now() < row.updated_ms + 60000)) {
      return { row, observation: "original" as const };
    }
    return { row: storage.finishQuarantineAction(row.guild_id, row.action_id, actor, "reconciled"), observation: "original" as const };
  }
  if (!sameOverwrite(live.before, row.planned)) return { row, observation: "conflict" as const };
  // Matching state after an uncertain apply does not establish who wrote it.
  if (!release || row.status !== "applied") return { row, observation: "proposed" as const };
  if (!live.botCanEdit) throw new Error("QUARANTINE_DENIED");
  const claimed = storage.claimQuarantineRelease(row.guild_id, row.action_id, actor);
  return { row: await writeAndVerify(rest, storage, claimed, actor, row.before, signal), observation: null };
}
