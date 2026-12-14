import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import { inspectMemberAccess } from "../permissions/access.js";

const messages = {
  en: {
    OWNER: "Owner", ADMIN: "Administrator", MANAGER: "Server manager",
    BELOW: "Target below caller and bot in hierarchy.", BLOCKED: "Hierarchy check blocked.",
    DENIED: "Access denied.", unavailable: "Access check unavailable.",
    disclaimer: "Read-only assessment; not permission to execute a sanction.",
  },
  fr: {
    OWNER: "Propriétaire", ADMIN: "Administrateur", MANAGER: "Gestionnaire du serveur",
    BELOW: "Cible sous le demandeur et le bot dans la hiérarchie.", BLOCKED: "Contrôle de hiérarchie refusé.",
    DENIED: "Accès refusé.", unavailable: "Contrôle d'accès indisponible.",
    disclaimer: "Consultation uniquement ; aucune autorisation de sanction.",
  },
  de: {
    OWNER: "Eigentümer", ADMIN: "Administrator", MANAGER: "Serververwalter",
    BELOW: "Ziel unter Aufrufer und Bot in der Hierarchie.", BLOCKED: "Hierarchieprüfung abgelehnt.",
    DENIED: "Zugriff verweigert.", unavailable: "Zugriffsprüfung nicht verfügbar.",
    disclaimer: "Nur Prüfung; keine Erlaubnis für Sanktionen.",
  },
};

export async function handleAccess(
  interaction: ChatInputCommandInteraction, signal: AbortSignal, current: () => boolean,
): Promise<void> {
  const language = interaction.locale === "fr" ? messages.fr : interaction.locale === "de" ? messages.de : messages.en;
  if (signal.aborted || !current() || !interaction.inGuild() || !interaction.guildId ||
      !interaction.client.user || interaction.replied || interaction.deferred) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content = language.unavailable;
  try {
    const target = interaction.options.getUser("member", true);
    const result = await inspectMemberAccess(interaction.client.rest, interaction.guildId,
      interaction.user.id, target.id, interaction.client.user.id,
      AbortSignal.any([signal, AbortSignal.timeout(5000)]));
    content = result.tier === "DENIED" ? language.DENIED :
      [language[result.tier], language[result.hierarchy], language.disclaimer].join(" ");
  } catch {
    // No API errors or user data in the response.
  }
  if (!signal.aborted && current()) {
    await interaction.editReply({ content, allowedMentions: { parse: [] } });
  }
}
