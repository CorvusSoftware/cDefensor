import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import { isSnowflake } from "../identifiers.js";
import { isExemptionKind } from "../persistence/storage.js";
import type { openStorage } from "../persistence/storage.js";
import { isGuildOwner, verifyExemptionTarget } from "../permissions/access.js";

const messages = {
  en: { denied: "Only the server owner can manage exemptions.", unavailable: "Exemption check unavailable.", present: "Exemption recorded.", absent: "No exemption recorded.", scope: "Does not grant permissions or disable corrections." },
  fr: { denied: "Seul le propriétaire peut gérer les exemptions.", unavailable: "Contrôle des exemptions indisponible.", present: "Exemption enregistrée.", absent: "Aucune exemption enregistrée.", scope: "Ne confère aucun droit et ne désactive pas les corrections." },
  de: { denied: "Nur der Servereigentümer kann Ausnahmen verwalten.", unavailable: "Ausnahmeprüfung nicht verfügbar.", present: "Ausnahme gespeichert.", absent: "Keine Ausnahme gespeichert.", scope: "Gewährt keine Rechte und deaktiviert keine Korrekturen." },
};

export async function handleExemptions(
  interaction: ChatInputCommandInteraction, storage: ReturnType<typeof openStorage>,
  signal: AbortSignal, current: () => boolean,
): Promise<void> {
  const language = interaction.locale === "fr" ? messages.fr : interaction.locale === "de" ? messages.de : messages.en;
  const guildId = interaction.guildId;
  if (!guildId || !interaction.inGuild() || signal.aborted || !current() ||
      interaction.replied || interaction.deferred) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content = language.unavailable;
  try {
    const operation = interaction.options.getString("operation", true);
    const kind = interaction.options.getString("kind", true);
    const id = interaction.options.getString("id", true);
    if (!isExemptionKind(kind) || !isSnowflake(id) ||
        (kind === "role" && id === guildId) ||
        !["add", "remove", "status"].includes(operation)) {
      throw new Error("INVALID_EXEMPTION_KEY");
    }
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const rest = interaction.client.rest;
    const actorId = interaction.user.id;
    if (!await isGuildOwner(rest, guildId, actorId, bounded)) {
      content = language.denied;
    } else {
      if (operation === "add") {
        await verifyExemptionTarget(rest, guildId, kind, id, bounded);
        // Ownership may have changed while validating the subject.
        if (!await isGuildOwner(rest, guildId, actorId, bounded)) {
          if (!signal.aborted && current()) await interaction.editReply({ content: language.denied, allowedMentions: { parse: [] } });
          return;
        }
      }
      bounded.throwIfAborted();
      if (!current()) return;
      if (operation !== "status") storage.setExemption(guildId, kind, id, operation === "add");
      content = [storage.hasExemption(guildId, kind, id) ? language.present : language.absent, language.scope].join(" ");
    }
  } catch {
    // Reject malformed data, unavailable REST or storage without exposing details.
  }
  if (!signal.aborted && current()) await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
