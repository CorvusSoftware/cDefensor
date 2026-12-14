import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import { inspectMemberAccess, isGuildOwner } from "../permissions/access.js";
import type { openStorage } from "../persistence/storage.js";

const messages = {
  en: {
    OWNER: "Owner", ADMIN: "Administrator", MANAGER: "Server manager",
    BELOW: "Target below caller and bot in hierarchy.", BLOCKED: "Hierarchy check blocked.",
    DENIED: "Access denied.", unavailable: "Access check unavailable.",
    disclaimer: "Read-only assessment; not permission to execute a sanction.",
    HIERARCHY: "Timeout blocked by hierarchy.", CALLER_PERMISSION: "Caller lacks ModerateMembers.",
    BOT_PERMISSION: "Bot lacks ModerateMembers.", TARGET_ADMIN: "Administrator target is protected.",
    TRUSTED: "Target has a trusted member or role exemption.", PREREQUISITES_MET: "Inspected timeout prerequisites met; execution disabled.",
  },
  fr: {
    OWNER: "Propriétaire", ADMIN: "Administrateur", MANAGER: "Gestionnaire du serveur",
    BELOW: "Cible sous le demandeur et le bot dans la hiérarchie.", BLOCKED: "Contrôle de hiérarchie refusé.",
    DENIED: "Accès refusé.", unavailable: "Contrôle d'accès indisponible.",
    disclaimer: "Consultation uniquement ; aucune autorisation de sanction.",
    HIERARCHY: "Timeout bloqué par la hiérarchie.", CALLER_PERMISSION: "Le demandeur ne dispose pas de ModerateMembers.",
    BOT_PERMISSION: "Le bot ne dispose pas de ModerateMembers.", TARGET_ADMIN: "La cible administrateur est protégée.",
    TRUSTED: "La cible bénéficie d’une exemption de membre ou rôle de confiance.", PREREQUISITES_MET: "Conditions du timeout vérifiées ; exécution désactivée.",
  },
  de: {
    OWNER: "Eigentümer", ADMIN: "Administrator", MANAGER: "Serververwalter",
    BELOW: "Ziel unter Aufrufer und Bot in der Hierarchie.", BLOCKED: "Hierarchieprüfung abgelehnt.",
    DENIED: "Zugriff verweigert.", unavailable: "Zugriffsprüfung nicht verfügbar.",
    disclaimer: "Nur Prüfung; keine Erlaubnis für Sanktionen.",
    HIERARCHY: "Timeout durch Hierarchie blockiert.", CALLER_PERMISSION: "Aufrufer hat kein ModerateMembers.",
    BOT_PERMISSION: "Bot hat kein ModerateMembers.", TARGET_ADMIN: "Administratorziel ist geschützt.",
    TRUSTED: "Ziel hat eine vertrauenswürdige Mitglieds- oder Rollenausnahme.", PREREQUISITES_MET: "Timeout-Voraussetzungen geprüft; Ausführung deaktiviert.",
  },
};

export async function handleAccess(
  interaction: ChatInputCommandInteraction, storage: Pick<ReturnType<typeof openStorage>, "hasExemption">,
  signal: AbortSignal, current: () => boolean,
): Promise<void> {
  const language = interaction.locale === "fr" ? messages.fr : interaction.locale === "de" ? messages.de : messages.en;
  if (signal.aborted || !current() || !interaction.inGuild() || !interaction.guildId ||
      !interaction.client.user || interaction.replied || interaction.deferred) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content = language.unavailable;
  try {
    const target = interaction.options.getUser("member", true);
    const guildId = interaction.guildId;
    const timeout = interaction.options.getBoolean("timeout") === true;
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    // Exemption details are owner-only, even for administrators.
    if (timeout && !await isGuildOwner(interaction.client.rest, guildId, interaction.user.id, bounded)) {
      content = language.DENIED;
    } else {
      const result = await inspectMemberAccess(interaction.client.rest, guildId,
        interaction.user.id, target.id, interaction.client.user.id, bounded,
        timeout ? (roleIds) => {
          if (!current()) throw new Error("INVALID_ACCESS_CONTEXT");
          return storage.hasExemption(guildId, "member", target.id) ||
            roleIds.some((id) => storage.hasExemption(guildId, "role", id));
        } : undefined);
      bounded.throwIfAborted();
      if (timeout && (result.tier !== "OWNER" ||
          !await isGuildOwner(interaction.client.rest, guildId, interaction.user.id, bounded))) {
        content = language.DENIED;
      } else {
        content = result.tier === "DENIED" ? language.DENIED :
          [language[result.tier], language[result.hierarchy],
            ...(result.timeout ? [language[result.timeout]] : []), language.disclaimer].join(" ");
      }
    }
  } catch {
    // No API errors or user data in the response.
  }
  if (!signal.aborted && current()) {
    await interaction.editReply({ content, allowedMentions: { parse: [] } });
  }
}
