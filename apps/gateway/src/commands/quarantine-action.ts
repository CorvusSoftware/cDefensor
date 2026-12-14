import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import type { openStorage } from "../persistence/storage.js";
import { isUuidV4 } from "../identifiers.js";
import { isGuildOwner } from "../permissions/access.js";
import { applyQuarantine, inspectOpenRestriction, reviewQuarantine } from "../enforcement/quarantine-action.js";

const messages = {
  en: { comparison: "Read-only comparison. Status and permissions are unchanged.", initiated: "Apply intent", releaseIntent: "Release intent", updated: "Last recorded transition", denied: "Restriction unavailable or denied.", empty: "No unresolved restrictions.", apply_unknown: "Apply outcome unknown", applied: "Restriction applied", release_unknown: "Release outcome unknown", released: "Released", failed: "Rejected", reconciled: "Original overwrite observed", original: "Original state", proposed: "Proposed state observed; not proof of authorship", conflict: "Conflict; no write", scope: "Single root text channel. No automatic replay. Manual release required." },
  fr: { comparison: "Règle observée en lecture seule. Aucun changement de statut ni de permission.", initiated: "Intention d’application", releaseIntent: "Intention de libération", updated: "Dernière transition enregistrée", denied: "Restriction indisponible ou refusée.", empty: "Aucune restriction non résolue.", apply_unknown: "Application incertaine", applied: "Restriction appliquée", release_unknown: "Libération incertaine", released: "Libérée", failed: "Rejetée", reconciled: "Règle initiale observée", original: "État initial", proposed: "État proposé observé ; auteur non prouvé", conflict: "Conflit ; aucune écriture", scope: "Un salon textuel sans catégorie. Aucun rejeu automatique. Libération manuelle nécessaire." },
  de: { comparison: "Nur Lesezugriff. Status und Berechtigungen bleiben unverändert.", initiated: "Anwendungsabsicht", releaseIntent: "Aufhebungsabsicht", updated: "Letzter gespeicherter Übergang", denied: "Beschränkung nicht verfügbar oder verweigert.", empty: "Keine offenen Beschränkungen.", apply_unknown: "Anwendung ungewiss", applied: "Beschränkung angewandt", release_unknown: "Aufhebung ungewiss", released: "Aufgehoben", failed: "Abgelehnt", reconciled: "Ursprüngliche Regel beobachtet", original: "Ursprünglicher Zustand", proposed: "Vorschlag beobachtet; Urheber nicht belegt", conflict: "Konflikt; kein Schreibzugriff", scope: "Ein Textkanal ohne Kategorie. Keine automatische Wiederholung. Manuelle Aufhebung erforderlich." },
};

export async function handleQuarantineAction(interaction: ChatInputCommandInteraction, storage: ReturnType<typeof openStorage>,
  enabledGuild: string | undefined, signal: AbortSignal, current: () => boolean): Promise<void> {
  const language = interaction.locale === "fr" ? messages.fr : interaction.locale === "de" ? messages.de : messages.en;
  const guildId = interaction.guildId, bot = interaction.client.user;
  if (!guildId || !bot || !interaction.inGuild() || signal.aborted || !current() || interaction.replied || interaction.deferred) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content = language.denied;
  try {
    const op = interaction.options.getString("operation", true);
    const id = interaction.options.getString("id");
    const verified = interaction.options.getBoolean("verified");
    if (!["apply", "release", "reconcile", "compare", "status", "list"].includes(op) ||
        (op === "list" ? id !== null : !isUuidV4(id)) ||
        (op === "apply" && enabledGuild !== guildId) ||
        (op === "apply" || op === "release" ? verified !== true : op === "reconcile" ? verified === false : verified !== null)) throw new Error("QUARANTINE_DENIED");
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const actor = interaction.user.id, rest = interaction.client.rest;
    if (!await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("QUARANTINE_DENIED");
    if (op === "list") {
      const rows = storage.listQuarantineActions(guildId);
      content = (rows.length ? rows.map(row => row.action_id + " | " + (row.status === "apply_unknown" ? "?" : row.status === "applied" ? "+" : "-")).join("\n") : language.empty) + "\n? = " + language.apply_unknown + " | + = " + language.applied + " | - = " + language.release_unknown + "\n" + language.scope;
    } else if (op === "compare" && isUuidV4(id)) {
      const row = storage.getQuarantineAction(guildId, id);
      if (!row) throw new Error("QUARANTINE_DENIED");
      const live = await inspectOpenRestriction(rest, row, actor, bot.id, bounded, current);
      if (!live) throw new Error("QUARANTINE_DENIED");
      content = [id, language[live.observation], language.comparison].join("\n");
    } else if (isUuidV4(id)) {
      let row = op === "apply" ? await applyQuarantine(rest, storage, guildId, id, actor, bot.id, bounded, current) :
        storage.getQuarantineAction(guildId, id);
      if (!row) throw new Error("QUARANTINE_DENIED");
      let note = "";
      if (op === "release" || op === "reconcile") {
        const result = await reviewQuarantine(rest, storage, row, actor, bot.id, op === "release", verified === true, bounded, current);
        row = result.row;
        if (result.observation) note = language[result.observation];
      }
      const previous = row.before === null ? "absent" : "allow=" + row.before.allow + ", deny=" + row.before.deny;
      content = [row.action_id, row.channel_id + " / " + row.member_id, language[row.status], previous,
        "allow=" + row.planned.allow + ", deny=" + row.planned.deny,
        language.initiated + ": " + row.applied_by + " | " + new Date(row.created_ms).toISOString(),
        ...(row.release_by !== null && row.release_ms !== null ? [
          language.releaseIntent + ": " + row.release_by + " | " + new Date(row.release_ms).toISOString(),
        ] : []),
        language.updated + ": " + row.updated_by + " | " + new Date(row.updated_ms).toISOString(),
        note, language.scope].filter(Boolean).join("\n");
    }
    if (!await isGuildOwner(rest, guildId, actor, bounded)) content = language.denied;
    bounded.throwIfAborted();
  } catch { content = language.denied; }
  if (!signal.aborted && current()) await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
