import { randomUUID } from "node:crypto";
import type { GuildMember } from "discord.js";

export function normalizeMemberJoined(member: GuildMember) {
  const timestamp = member.joinedTimestamp;
  if (member.partial || !member.guild.available ||
      typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) ||
      typeof member.id !== "string" || member.id.length > 20 ||
      typeof member.guild.id !== "string" || member.guild.id.length > 20 ||
      member.user.id !== member.id || typeof member.user.bot !== "boolean") {
    throw new Error("INVALID_MEMBER_EVENT");
  }
  return {
    schema_version: 1,
    event_id: randomUUID(),
    kind: "member_joined",
    guild_id: member.guild.id,
    member_id: member.id,
    occurred_at: new Date(timestamp).toISOString(),
    is_bot: member.user.bot,
  };
}
