import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import type { openStorage } from "../persistence/storage.js";
import { isSnowflake, isUuidV4 } from "../identifiers.js";
import { isGuildOwner } from "../permissions/access.js";
import { compareManualTimeout, executeManualTimeout, inspectTimeoutTarget, reconcileManualTimeout } from "../enforcement/manual-timeout.js";

const messages = {
  en: { denied: "Action unavailable or denied.", pending: "Awaiting confirmation", unknown: "Unknown outcome; never retry automatically", succeeded: "Timeout confirmed by response", failed: "Failed or expired", reconciled: "Reconciled by read-only inspection", matched: "Matching observed state", unconfirmed: "Effect not established", empty: "No unresolved actions.", next: "Next page: list with ID", requested: "Requested until", previous: "Previous until", none: "None", scope: "Manual 60-second timeout only. Verify a violation independently; a raid observation is not proof." },
  fr: { denied: "Action indisponible ou refusée.", pending: "En attente de confirmation", unknown: "Résultat incertain ; aucun rejeu automatique", succeeded: "Timeout confirmé par la réponse", failed: "Échec ou expiration", reconciled: "Réconcilié par lecture seule", matched: "État observé correspondant", unconfirmed: "Effet non établi", empty: "Aucune action non résolue.", next: "Page suivante : list avec ID", requested: "Demandé jusqu’au", previous: "Précédent jusqu’au", none: "Aucun", scope: "Timeout manuel de 60 secondes uniquement. Vérifier une infraction indépendamment ; une observation de raid ne constitue pas une preuve." },
  de: { denied: "Aktion nicht verfügbar oder verweigert.", pending: "Bestätigung ausstehend", unknown: "Ungewisser Ausgang; keine automatische Wiederholung", succeeded: "Timeout durch Antwort bestätigt", failed: "Fehlgeschlagen oder abgelaufen", reconciled: "Durch Leseprüfung abgeglichen", matched: "Passender beobachteter Zustand", unconfirmed: "Wirkung nicht belegt", empty: "Keine offenen Aktionen.", next: "Nächste Seite: list mit ID", requested: "Angefordert bis", previous: "Vorher bis", none: "Kein", scope: "Nur manueller Timeout von 60 Sekunden. Verstoß unabhängig prüfen; Raid-Beobachtung ist kein Beweis." },
};

const comparison = {
  en: { requested: "Requested expiry observed", previous: "Previous state observed", absent: "No expiry returned",
    different: "Different expiry observed", scope: "Read only. Outcome still unknown. An expiry does not prove who set it." },
  fr: { requested: "Échéance demandée observée", previous: "État initial observé", absent: "Aucune échéance renvoyée",
    different: "Échéance différente observée", scope: "Lecture seule. Résultat toujours inconnu. Une échéance ne prouve pas qui l’a fixée." },
  de: { requested: "Angefordertes Ende festgestellt", previous: "Ausgangszustand festgestellt", absent: "Kein Endzeitpunkt angegeben",
    different: "Abweichendes Ende festgestellt", scope: "Nur Lesezugriff. Ergebnis weiterhin ungewiss. Der Zeitpunkt belegt keine Urheberschaft." },
};

export async function handleManualTimeout(interaction: ChatInputCommandInteraction, storage: ReturnType<typeof openStorage>,
  enabledGuild: string | undefined, signal: AbortSignal, current: () => boolean): Promise<void> {
  const language = interaction.locale === "fr" ? messages.fr : interaction.locale === "de" ? messages.de : messages.en;
  const guildId = interaction.guildId, bot = interaction.client.user;
  if (!guildId || !bot || !interaction.inGuild() || signal.aborted || !current() || interaction.replied || interaction.deferred) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content = language.denied;
  try {
    const op = interaction.options.getString("operation", true);
    const id = interaction.options.getString("id");
    const member = interaction.options.getString("member");
    const verified = interaction.options.getBoolean("verified");
    if ((op === "list" ? id !== null && !isUuidV4(id) : !isUuidV4(id)) ||
        !["list", "prepare", "confirm", "status", "compare", "reconcile"].includes(op) ||
        ((op === "prepare" || op === "confirm") && enabledGuild !== guildId) ||
        (op === "prepare" ? !isSnowflake(member) : member !== null) ||
        (op === "confirm" ? verified !== true : verified !== null)) throw new Error("TIMEOUT_DENIED");
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const actor = interaction.user.id, rest = interaction.client.rest;
    if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("TIMEOUT_DENIED");
    if (op === "list") {
      const page = storage.listUnresolvedTimeouts(guildId, id);
      bounded.throwIfAborted();
      if (!current()) return;
      if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("TIMEOUT_DENIED");
      content = [
        ...(page.actions.length ? page.actions.map(row => [language[row.status], row.action_id, row.member_id,
          language.requested + ": " + (row.requested_until ?? language.none)].join(" | ")) : [language.empty]),
        ...(page.next_cursor ? [language.next + ": " + page.next_cursor] : []),
        language.scope,
      ].join("\n");
    } else if (op === "compare" && isUuidV4(id)) {
      const row = storage.getManualTimeout(guildId, id);
      const state = await compareManualTimeout(rest, row, bounded);
      if (!current() || !await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("TIMEOUT_DENIED");
      bounded.throwIfAborted();
      const labels = interaction.locale === "fr" ? comparison.fr : interaction.locale === "de" ? comparison.de : comparison.en;
      content = [id, labels[state], labels.scope].join("\n");
    } else {
      if (!isUuidV4(id)) throw new Error("TIMEOUT_DENIED");
      let row;
      if (op === "prepare") {
        const source = storage.getTimeoutSource(guildId, id, actor, Date.now());
        if (source.member_id !== member) throw new Error("TIMEOUT_DENIED");
        const previous = await inspectTimeoutTarget(rest, storage, guildId, actor, bot.id, source.member_id, source.joined_at, bounded);
        bounded.throwIfAborted();
        if (!current()) return;
        row = storage.prepareManualTimeout(guildId, id, actor, previous, Date.now());
      } else {
        row = storage.getManualTimeout(guildId, id);
        if (op === "confirm") row = await executeManualTimeout(rest, storage, row, actor, bot.id, bounded, current);
        if (op === "reconcile") row = await reconcileManualTimeout(rest, storage, row, actor, bounded, current);
      }
      bounded.throwIfAborted();
      if (!current()) return;
      if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("TIMEOUT_DENIED");
      content = [language[row.status], row.action_id, row.member_id,
        language.previous + ": " + (row.previous_until ?? language.none),
        language.requested + ": " + (row.requested_until ?? language.none),
        ...(row.outcome === "MATCHED" ? [language.matched] : row.outcome === "UNCONFIRMED" ? [language.unconfirmed] : []),
        language.scope].join("\n");
    }
  } catch { /* No raw errors or private data. */ }
  if (!signal.aborted && current()) await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
