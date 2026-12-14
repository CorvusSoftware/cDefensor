import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import type { openStorage } from "../persistence/storage.js";
import { isGuildOwner } from "../permissions/access.js";

const messages = {
  en: { emptyUnknown: "No unknown outcomes on this page.", unknown: "Unknown outcomes only. Check the current state before taking further action.", denied: "Audit unavailable or denied.", empty: "No retained actions.", next: "Next cursor", review: "Review", timeout: "Timeout", restriction: "Restriction", automatic: "Automatic", scope: "Latest recorded state per action; not a complete Discord audit log. No target IDs or raw content." },
  fr: { emptyUnknown: "Aucun résultat inconnu sur cette page.", unknown: "Résultats inconnus uniquement. Vérifiez l’état avant toute nouvelle action.", denied: "Audit indisponible ou refusé.", empty: "Aucune action conservée.", next: "Curseur suivant", review: "Revue", timeout: "Timeout", restriction: "Restriction", automatic: "Automatique", scope: "Dernier état enregistré par action ; pas un journal Discord exhaustif. Aucun ID de cible ni contenu brut." },
  de: { emptyUnknown: "Keine unbekannten Ergebnisse auf dieser Seite.", unknown: "Nur unbekannte Ergebnisse. Vor weiteren Aktionen den Zustand prüfen.", denied: "Audit nicht verfügbar oder verweigert.", empty: "Keine gespeicherten Aktionen.", next: "Nächster Cursor", review: "Prüfung", timeout: "Timeout", restriction: "Beschränkung", automatic: "Automatisch", scope: "Letzter gespeicherter Zustand je Aktion; kein vollständiges Discord-Audit. Keine Ziel-IDs oder Rohinhalte." },
};

export async function handleActionAudit(interaction: ChatInputCommandInteraction, storage: ReturnType<typeof openStorage>,
  signal: AbortSignal, current: () => boolean): Promise<void> {
  const language = interaction.locale === "fr" ? messages.fr : interaction.locale === "de" ? messages.de : messages.en;
  const guildId = interaction.guildId;
  if (!guildId || !interaction.inGuild() || signal.aborted || !current() || interaction.replied || interaction.deferred) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content = language.denied;
  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const actor = interaction.user.id, rest = interaction.client.rest;
    if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("AUDIT_DENIED");
    const filter = interaction.options.getString("filter");
    const page = storage.listActionAudit(guildId, interaction.options.getString("cursor"), Date.now(), filter);
    if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("AUDIT_DENIED");
    bounded.throwIfAborted();
    if (!current()) return;
    content = [
      ...(filter === "unknown" && page.entries.length ? [language.unknown] : []),
      ...(page.entries.length ? page.entries.map(row => [
        language[row.kind], row.action_id, row.status, new Date(row.changed_ms).toISOString(),
        row.actor_id ?? language.automatic,
      ].join(" | ")) : [filter === "unknown" ? language.emptyUnknown : language.empty]),
      ...(page.next_cursor ? [language.next + ": " + page.next_cursor] : []),
      language.scope,
    ].join("\n");
  } catch { /* Do not expose raw API or SQLite errors. */ }
  if (!signal.aborted && current()) await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
