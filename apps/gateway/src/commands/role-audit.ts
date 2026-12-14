import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import type { Guard } from "../orchestration/guard.js";
import type { openStorage } from "../persistence/storage.js";
import { isSnowflake, isUuidV4 } from "../identifiers.js";
import { isGuildOwner } from "../permissions/access.js";
import { inspectRoleUpdate, inspectMemberRoleUpdate } from "../audit/attribution.js";

const messages = {
  en: { member: "Member", role: "Role", critical: "Critical signal", elevated: "Elevated signal", other: "Other change", unclassified: "Unclassified", next: "Next cursor", triage: "Priority reflects selected newly granted role bits, not effective member permissions.", add: "Role added", remove: "Role removed", memberTriage: "Classification reflects cached permissions of the added role, not effective or newly gained member permissions.", memberScope: "Observed single-role changes only; not a complete membership history.", denied: "Role audit unavailable or denied.", empty: "No retained observations.", matched: "Possible match; actor ID", self: "Own bot action; ignored.", uncertain: "Attribution uncertain.", too_early: "Audit window not closed.", not_applicable: "Not applicable.", scope: "Observed permission changes only; incomplete journal, no proof of attack or authority to sanction." },
  fr: { member: "Membre", role: "Rôle", critical: "Signal critique", elevated: "Signal élevé", other: "Autre changement", unclassified: "Non classé", next: "Curseur suivant", triage: "Priorité selon certains bits nouvellement accordés au rôle, pas les droits effectifs des membres.", add: "Rôle ajouté", remove: "Rôle retiré", memberTriage: "Classement selon les permissions en cache du rôle ajouté, pas les droits effectifs ou nouvellement acquis du membre.", memberScope: "Changements d’un seul rôle observés ; historique d’adhésion incomplet.", denied: "Audit des rôles indisponible ou refusé.", empty: "Aucune observation conservée.", matched: "Correspondance possible ; ID acteur", self: "Action du bot lui-même ; ignorée.", uncertain: "Attribution incertaine.", too_early: "Fenêtre d’audit non clôturée.", not_applicable: "Non applicable.", scope: "Changements de permissions observés uniquement ; journal incomplet, aucune preuve d’attaque ni autorisation de sanction." },
  de: { member: "Mitglied", role: "Rolle", critical: "Kritisches Signal", elevated: "Erhöhtes Signal", other: "Andere Änderung", unclassified: "Nicht klassifiziert", next: "Nächster Cursor", triage: "Priorität nach ausgewählten neu gewährten Rollenbits, nicht nach effektiven Mitgliedsrechten.", add: "Rolle hinzugefügt", remove: "Rolle entfernt", memberTriage: "Einstufung nach gecachten Rechten der hinzugefügten Rolle, nicht nach effektiven oder neu erworbenen Mitgliedsrechten.", memberScope: "Nur beobachtete Einzelrollenänderungen; unvollständiger Mitgliedschaftsverlauf.", denied: "Rollen-Audit nicht verfügbar oder verweigert.", empty: "Keine gespeicherten Beobachtungen.", matched: "Möglicher Treffer; Akteur-ID", self: "Eigene Bot-Aktion; ignoriert.", uncertain: "Zuordnung unsicher.", too_early: "Audit-Zeitfenster noch offen.", not_applicable: "Nicht anwendbar.", scope: "Nur beobachtete Rechteänderungen; unvollständiges Protokoll, kein Angriffsnachweis oder Sanktionsrecht." },
};

const contextMessages = {
  en: { arrival: "Bot arrival incident", scope: "Sensitive changes within 60 s of the grant. Signed offsets use receipt times. Matching masks do not establish cause, actor or effective access.", empty: "No matching change retained.", more: "Showing the five closest matches." },
  fr: { arrival: "Incident lié à l’arrivée du bot", scope: "Changements sensibles dans les 60 s avant ou après l’ajout. Écart signé entre les réceptions. La concordance des masques ne prouve ni cause, ni auteur, ni droits effectifs.", empty: "Aucun changement concordant conservé.", more: "Seules les cinq correspondances les plus proches sont affichées." },
  de: { arrival: "Vorfall zum Bot-Beitritt", scope: "Sensible Änderungen innerhalb von 60 s vor oder nach der Zuweisung. Zeitabstand nach Empfang. Gleiche Masken belegen weder Ursache noch Akteur oder tatsächliche Rechte.", empty: "Keine passende Änderung gespeichert.", more: "Die fünf zeitlich nächsten Treffer werden angezeigt." },
};

export async function handleRoleAudit(interaction: ChatInputCommandInteraction, storage: ReturnType<typeof openStorage>,
  signal: AbortSignal, current: () => boolean, guard: Pick<Guard, "matchesRoleGrant">): Promise<void> {
  const language = interaction.locale === "fr" ? messages.fr : interaction.locale === "de" ? messages.de : messages.en;
  const guildId = interaction.guildId, bot = interaction.client.user;
  if (!guildId || !bot || !interaction.inGuild() || signal.aborted || !current() || interaction.replied || interaction.deferred) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content = language.denied;
  try {
    const operation = interaction.options.getString("operation", true);
    const id = interaction.options.getString("id") ?? null;
    const cursor = interaction.options.getString("cursor") ?? null;
    const priority = operation === "priority" || operation === "priority-member";
    if (priority ? id !== null : cursor !== null) throw new Error("ROLE_AUDIT_DENIED");
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const actor = interaction.user.id, rest = interaction.client.rest;
    if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("ROLE_AUDIT_DENIED");
    if (priority) {
      const page = operation === "priority-member"
        ? storage.listPriorityMemberRoleObservations(guildId, cursor)
        : storage.listPriorityRoleObservations(guildId, cursor);
      content = (page.entries.length ? page.entries.map(row => [
        row.observation_id,
        ...("member_id" in row ? [language.member + " " + row.member_id, language.role + " " + row.role_id] : [row.role_id]),
        language[row.severity], new Date(row.observed_ms).toISOString(),
        "role_mask" in row ? row.role_mask : row.before_mask + " -> " + row.after_mask,
      ].join(" | ")).join("\n") : language.empty) +
        (page.next_cursor ? "\n" + language.next + ": " + page.next_cursor : "");
    } else if (operation === "list" && isSnowflake(id)) {
      const rows = storage.listRoleObservations(guildId, id);
      content = rows.length ? rows.map(row => [row.observation_id, new Date(row.observed_ms).toISOString(),
        row.before_mask + " -> " + row.after_mask, language[row.severity], "rev " + row.policy_revision].join(" | ")).join("\n") : language.empty;
    } else if (operation === "list-member" && isSnowflake(id)) {
      const rows = storage.listMemberRoleObservations(guildId, id);
      content = rows.length ? rows.map(row => [row.observation_id, new Date(row.observed_ms).toISOString(),
        language[row.direction], row.role_id, language[row.severity], row.role_mask ?? "-", "rev " + row.policy_revision].join(" | ")).join("\n") : language.empty;
    } else if (operation === "context-member" && isUuidV4(id)) {
      const labels = interaction.locale === "fr" ? contextMessages.fr : interaction.locale === "de" ? contextMessages.de : contextMessages.en;
      const context = storage.getRoleGrantContext(guildId, id);
      const lines: string[] = [];
      if (context) {
        for (const change of context.changes) {
          const delta = change.observed_ms - context.observed_ms;
          const matches = guard.matchesRoleGrant(context.mask, change.before_mask, change.after_mask, delta);
          if (typeof matches !== "boolean") throw new Error("INVALID_GUARD_RESPONSE");
          if (!matches) continue;
          if (lines.length === 5) { lines.push(labels.more); break; }
          lines.push([change.observation_id, language[change.severity], (delta > 0 ? "+" : "") + delta + " ms",
            change.before_mask + " -> " + change.after_mask].join(" | "));
        }
      }
      content = context ? (lines.length ? lines.join("\n") : labels.empty) + "\n" + labels.scope : language.not_applicable;
      if (context?.bot_incident_id) content += "\n" + labels.arrival + " | " + context.bot_incident_id;
    } else if (operation === "inspect-member" && isUuidV4(id)) {
      const source = storage.getMemberRoleObservation(guildId, id);
      const attribution = await inspectMemberRoleUpdate(rest, guildId, source, bot.id, bounded);
      if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("ROLE_AUDIT_DENIED");
      bounded.throwIfAborted();
      if (!current()) return;
      const fresh = storage.getMemberRoleObservation(guildId, id);
      if (JSON.stringify(fresh) !== JSON.stringify(source)) throw new Error("ROLE_AUDIT_CONTEXT_CHANGED");
      content = attribution.status === "matched" ? language.matched + ": " + attribution.actor_id : language[attribution.status];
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
    if ((operation === "list" || operation === "list-member" || operation === "context-member" || priority) && !await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("ROLE_AUDIT_DENIED");
    bounded.throwIfAborted();
    if (!current()) return;
    content += "\n" + (operation.endsWith("-member") ? language.memberScope + " " : "") + language.scope;
    if (operation === "priority" || operation === "list") content += "\n" + language.triage;
    if (operation === "list-member" || operation === "priority-member") content += "\n" + language.memberTriage;
  } catch { content = language.denied; }
  if (!signal.aborted && current()) await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
