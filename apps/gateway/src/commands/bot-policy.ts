import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import type { openStorage } from "../persistence/storage.js";
import { isSnowflake } from "../identifiers.js";
import { isGuildOwner } from "../permissions/access.js";

const messages = {
  en: { denied: "Bot policy unavailable or denied.", conflict: "Policy revision changed.", enabled: "List enabled", disabled: "List disabled", revision: "Revision", empty: "Empty list", scope: "Exact IDs preapproved locally. Observe mode only; not a Discord permission or sanction." },
  fr: { denied: "Politique des bots indisponible ou refusée.", conflict: "La révision de politique a changé.", enabled: "Liste activée", disabled: "Liste désactivée", revision: "Révision", empty: "Liste vide", scope: "IDs exacts préautorisés localement. Mode observe uniquement ; ni permission Discord ni sanction." },
  de: { denied: "Bot-Richtlinie nicht verfügbar oder verweigert.", conflict: "Richtlinienrevision geändert.", enabled: "Liste aktiviert", disabled: "Liste deaktiviert", revision: "Revision", empty: "Leere Liste", scope: "Exakte IDs lokal freigegeben. Nur Beobachtungsmodus; kein Discord-Recht oder Sanktion." },
};

export async function handleBotPolicy(interaction: ChatInputCommandInteraction, storage: ReturnType<typeof openStorage>,
  signal: AbortSignal, current: () => boolean): Promise<void> {
  const language = interaction.locale === "fr" ? messages.fr : interaction.locale === "de" ? messages.de : messages.en;
  const guildId = interaction.guildId;
  if (!guildId || !interaction.inGuild() || signal.aborted || !current() || interaction.replied || interaction.deferred) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content = language.denied;
  try {
    const operation = interaction.options.getString("operation", true);
    const revision = interaction.options.getInteger("revision");
    const bot = interaction.options.getString("bot");
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const actor = interaction.user.id, rest = interaction.client.rest;
    if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("BOT_POLICY_DENIED");
    bounded.throwIfAborted();
    if (!current()) return;
    let policy;
    if (operation === "status" && revision === null && bot === null) {
      policy = storage.getBotPolicy(guildId);
    } else if ((operation === "enable" || operation === "disable" || operation === "add" || operation === "remove") &&
        revision !== null && (operation === "add" || operation === "remove" ? isSnowflake(bot) : bot === null)) {
      policy = storage.setBotPolicy(guildId, revision, operation, bot);
    } else throw new Error("INVALID_BOT_POLICY");
    if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("BOT_POLICY_DENIED");
    bounded.throwIfAborted();
    if (!current()) return;
    content = [language.revision + ": " + policy.revision, policy.enabled ? language.enabled : language.disabled,
      policy.ids.length ? policy.ids.join("\n") : language.empty, language.scope].join("\n");
  } catch (error) {
    if (error instanceof Error && error.message === "POLICY_REVISION_CONFLICT") content = language.conflict;
  }
  if (!signal.aborted && current()) await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
