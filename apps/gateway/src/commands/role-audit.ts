import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import type { openStorage } from "../persistence/storage.js";
import { isSnowflake, isUuidV4 } from "../identifiers.js";
import { isGuildOwner } from "../permissions/access.js";
import { inspectRoleUpdate } from "../audit/attribution.js";

const messages = {
  en: { denied: "Role audit unavailable or denied.", empty: "No retained observations.", matched: "Possible match; actor ID", self: "Own bot action; ignored.", uncertain: "Attribution uncertain.", too_early: "Audit window not closed.", not_applicable: "Not applicable.", scope: "Observed permission changes only; incomplete journal, no proof of attack or authority to sanction." },
  fr: { denied: "Audit des rôles indisponible ou refusé.", empty: "Aucune observation conservée.", matched: "Correspondance possible ; ID acteur", self: "Action du bot lui-même ; ignorée.", uncertain: "Attribution incertaine.", too_early: "Fenêtre d’audit non clôturée.", not_applicable: "Non applicable.", scope: "Changements de permissions observés uniquement ; journal incomplet, aucune preuve d’attaque ni autorisation de sanction." },
  de: { denied: "Rollen-Audit nicht verfügbar oder verweigert.", empty: "Keine gespeicherten Beobachtungen.", matched: "Möglicher Treffer; Akteur-ID", self: "Eigene Bot-Aktion; ignoriert.", uncertain: "Zuordnung unsicher.", too_early: "Audit-Zeitfenster noch offen.", not_applicable: "Nicht anwendbar.", scope: "Nur beobachtete Rechteänderungen; unvollständiges Protokoll, kein Angriffsnachweis oder Sanktionsrecht." },
};

export async function handleRoleAudit(interaction: ChatInputCommandInteraction, storage: ReturnType<typeof openStorage>,
  signal: AbortSignal, current: () => boolean): Promise<void> {
  const language = interaction.locale === "fr" ? messages.fr : interaction.locale === "de" ? messages.de : messages.en;
  const guildId = interaction.guildId, bot = interaction.client.user;
  if (!guildId || !bot || !interaction.inGuild() || signal.aborted || !current() || interaction.replied || interaction.deferred) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content = language.denied;
  try {
    const operation = interaction.options.getString("operation", true);
    const id = interaction.options.getString("id", true);
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const actor = interaction.user.id, rest = interaction.client.rest;
    if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("ROLE_AUDIT_DENIED");
    if (operation === "list" && isSnowflake(id)) {
      const rows = storage.listRoleObservations(guildId, id);
      content = rows.length ? rows.map(row => [row.observation_id, new Date(row.observed_ms).toISOString(),
        row.before_mask + " -> " + row.after_mask, "rev " + row.policy_revision].join(" | ")).join("\n") : language.empty;
    } else if (operation === "inspect" && isUuidV4(id)) {
      const source = storage.getRoleObservation(guildId, id);
      const attribution = await inspectRoleUpdate(rest, guildId, source, bot.id, bounded);
      if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("ROLE_AUDIT_DENIED");
      bounded.throwIfAborted();
      if (!current()) return;
      const fresh = storage.getRoleObservation(guildId, id);
      if (JSON.stringify(fresh) !== JSON.stringify(source)) throw new Error("ROLE_AUDIT_CONTEXT_CHANGED");
      content = attribution.status === "matched" ? language.matched + ": " + attribution.actor_id : language[attribution.status];
    } else throw new Error("ROLE_AUDIT_DENIED");
    if (operation === "list" && !await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("ROLE_AUDIT_DENIED");
    bounded.throwIfAborted();
    if (!current()) return;
    content += "\n" + language.scope;
  } catch { content = language.denied; }
  if (!signal.aborted && current()) await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
