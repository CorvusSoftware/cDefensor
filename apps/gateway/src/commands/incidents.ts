import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import type { openStorage } from "../persistence/storage.js";
import { isUuidV4 } from "../identifiers.js";
import { isGuildOwner } from "../permissions/access.js";
import { inspectBotAddition } from "../audit/attribution.js";

const messages = {
  en: { listed: "Bot listed", unlisted: "Bot not listed", next: "Next cursor", related: "Related observations", revision: "Revision", correlation: "Time-grouping only; not a shared attacker or action.", BOT_ARRIVAL_OBSERVED: "Bot arrival observed", RAID_THRESHOLD_EXCEEDED: "Join threshold reached", unclassified: "Unclassified", moderate: "Moderate signal", elevated: "Elevated signal", triage: "Review priority only; no proof of attack.", denied: "Only the server owner can review incidents.", unavailable: "Incident review unavailable.", empty: "No recent incidents.", pending: "Awaiting confirmation", succeeded: "Acknowledged", cancelled: "Cancelled", unreviewed: "Not reviewed", scope: "Local acknowledgement only; no Discord sanction.", action: "Action ID", members: "Observed members", conflict: "Review already resolved differently.", matched: "Possible audit match; actor ID", uncertain: "Audit attribution uncertain.", self: "Own bot action; ignored.", not_applicable: "Source is not a bot arrival.", too_early: "Audit window not yet closed. Try later.", auditScope: "Informational only; no proof of attack or authority to sanction." },
  fr: { listed: "Bot autorisé par la liste", unlisted: "Bot absent de la liste", next: "Curseur suivant", related: "Observations liées", revision: "Révision", correlation: "Regroupement temporel uniquement ; ni acteur ni action communs présumés.", BOT_ARRIVAL_OBSERVED: "Arrivée de bot observée", RAID_THRESHOLD_EXCEEDED: "Seuil d’arrivées atteint", unclassified: "Non classé", moderate: "Signal modéré", elevated: "Signal élevé", triage: "Priorité de revue uniquement ; aucune preuve d’attaque.", denied: "Seul le propriétaire peut examiner les incidents.", unavailable: "Revue indisponible.", empty: "Aucun incident récent.", pending: "En attente de confirmation", succeeded: "Acquitté", cancelled: "Annulé", unreviewed: "Non examiné", scope: "Acquittement local uniquement ; aucune sanction Discord.", action: "ID d'action", members: "Membres observés", conflict: "La revue a déjà été résolue autrement.", matched: "Correspondance d’audit possible ; ID acteur", uncertain: "Attribution d’audit incertaine.", self: "Action du bot lui-même ; ignorée.", not_applicable: "La source n’est pas une arrivée de bot.", too_early: "Fenêtre d’audit non clôturée. Réessayez plus tard.", auditScope: "Information uniquement ; aucune preuve d’attaque ni autorisation de sanction." },
  de: { listed: "Bot gelistet", unlisted: "Bot nicht gelistet", next: "Nächster Cursor", related: "Verbundene Beobachtungen", revision: "Revision", correlation: "Nur zeitliche Gruppierung; kein gemeinsamer Akteur oder gemeinsame Aktion belegt.", BOT_ARRIVAL_OBSERVED: "Bot-Beitritt beobachtet", RAID_THRESHOLD_EXCEEDED: "Beitrittsschwelle erreicht", unclassified: "Nicht klassifiziert", moderate: "Mäßiges Signal", elevated: "Erhöhtes Signal", triage: "Nur Prüfpriorität; kein Angriffsnachweis.", denied: "Nur der Servereigentümer kann Vorfälle prüfen.", unavailable: "Vorfallprüfung nicht verfügbar.", empty: "Keine aktuellen Vorfälle.", pending: "Bestätigung ausstehend", succeeded: "Bestätigt", cancelled: "Abgebrochen", unreviewed: "Nicht geprüft", scope: "Nur lokale Bestätigung; keine Discord-Sanktion.", action: "Aktions-ID", members: "Beobachtete Mitglieder", conflict: "Prüfung bereits anders abgeschlossen.", matched: "Möglicher Audit-Treffer; Akteur-ID", uncertain: "Audit-Zuordnung unsicher.", self: "Eigene Bot-Aktion; ignoriert.", not_applicable: "Quelle ist kein Bot-Beitritt.", too_early: "Audit-Zeitfenster noch offen. Später erneut versuchen.", auditScope: "Nur Information; kein Angriffsnachweis oder Sanktionsrecht." },
};

export async function handleIncidents(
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
    const id = interaction.options.getString("id");
    const cursor = interaction.options.getString("cursor") ?? null;
    if (operation === "list" ? id !== null : cursor !== null ||
        !["prepare", "confirm", "cancel", "audit"].includes(operation) || !isUuidV4(id)) {
      throw new Error("INVALID_REVIEW_CONTEXT");
    }
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const actor = interaction.user.id;
    const owner = await isGuildOwner(interaction.client.rest, guildId, actor, bounded);
    bounded.throwIfAborted();
    if (!current()) return;
    if (!owner) {
      content = language.denied;
    } else if (operation === "list") {
      const page = storage.pageIncidentReviews(guildId, cursor);
      if (!await isGuildOwner(interaction.client.rest, guildId, actor, bounded)) throw new Error("REVIEW_UNAVAILABLE");
      bounded.throwIfAborted();
      if (!current()) return;
      const incidents = page.entries;
      content = incidents.length ? incidents.map((incident) => [
        incident.incident_id, incident.decided_at,
        language[incident.reason_code] + " | " + language[incident.severity],
        ...(incident.bot_policy_status === "not_evaluated" ? [] : [language[incident.bot_policy_status]]),
        language.members + ": " + incident.observed_members + "/" + incident.join_threshold + " (" + incident.window_seconds + " s)",
        language.related + ": " + incident.correlation.related_count + " | " +
          language.revision + " " + incident.correlation.policy_revision + " | " +
          incident.correlation.start + " / " + incident.correlation.window_seconds + " s",
        incident.review ? language[incident.review.status] + " (" + incident.review.action_id + ")" : language.unreviewed,
      ].join(" | ")).join("\n") : language.empty;
      content += (page.next_cursor ? "\n" + language.next + ": " + page.next_cursor : "") +
        "\n" + language.correlation + " " + language.triage + " " + language.scope;
    } else if (operation === "audit" && isUuidV4(id)) {
      const bot = interaction.client.user;
      if (!bot) throw new Error("INVALID_AUDIT_CONTEXT");
      const source = storage.getIncidentSource(guildId, id);
      const attribution = await inspectBotAddition(interaction.client.rest, guildId, source, bot.id, bounded);
      // Do not disclose actor data after ownership or incident context has changed.
      const stillOwner = await isGuildOwner(interaction.client.rest, guildId, actor, bounded);
      bounded.throwIfAborted();
      if (!current()) return;
      const fresh = storage.getIncidentSource(guildId, id);
      if (fresh.member_id !== source.member_id || fresh.occurred_at !== source.occurred_at ||
          fresh.is_bot !== source.is_bot) throw new Error("INVALID_AUDIT_CONTEXT");
      content = stillOwner ? (attribution.status === "matched"
        ? language.matched + ": " + attribution.actor_id
        : language[attribution.status]) + "\n" + language.auditScope : language.denied;
    } else if (isUuidV4(id)) {
      const review = operation === "prepare" ? storage.prepareIncidentReview(guildId, id, actor) :
        storage.resolveIncidentReview(guildId, id, actor, operation === "confirm" ? "succeeded" : "cancelled");
      content = [language[review.status], language.action + ": " + review.action_id, language.scope].join("\n");
    }
  } catch (error) {
    if (error instanceof Error && error.message === "REVIEW_STATE_CONFLICT") content = language.conflict;
  }
  if (!signal.aborted && current()) await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
