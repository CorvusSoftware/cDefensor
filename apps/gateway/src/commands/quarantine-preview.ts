import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import { inspectQuarantinePreview, compareRestriction } from "../enforcement/quarantine-preview.js";
import { isSnowflake, isUuidV4 } from "../identifiers.js";
import { isGuildOwner } from "../permissions/access.js";
import type { openStorage } from "../persistence/storage.js";

const messages = {
  en: { canSend: "Channel send permission before/after", botEdit: "Inspected bot overwrite permissions", yes: "Yes", no: "No", saved: "Saved local plan (10 min)", discarded: "Plan discarded locally.", matches_proposed: "Observed overwrite matches proposal; effect not attributed.", conflict: "Conflict: observed overwrite differs from both states.", unavailable: "Preview unavailable or denied.", previous: "Previous SendMessages overwrite", before: "Previous overwrite / exact restoration", planned: "Proposed overwrite", absent: "Absent", allow: "Allow", deny: "Deny", remove: "No overwrite (remove newly created overwrite on restoration)", unchanged: "Already denied; no change proposed.", stable: "Previous overwrite unchanged.", scope: "Preview only, not authorization. Channel permission bits only, not timeout, membership screening or threads. No Discord write. Future restoration requires a fresh conflict check." },
  fr: { canSend: "Permission d’envoi du salon avant/après", botEdit: "Permissions de modification du bot inspectées", yes: "Oui", no: "Non", saved: "Plan local enregistré (10 min)", discarded: "Plan supprimé localement.", matches_proposed: "Règle observée identique à la proposition ; effet non attribué.", conflict: "Conflit : règle observée différente des deux états.", unavailable: "Aperçu indisponible ou refusé.", previous: "Règle SendMessages précédente", before: "Règle précédente / restauration exacte", planned: "Règle proposée", absent: "Absente", allow: "Autoriser", deny: "Refuser", remove: "Aucune règle (supprimer la règle créée lors de la restauration)", unchanged: "Déjà refusé ; aucun changement proposé.", stable: "Règle précédente inchangée.", scope: "Aperçu uniquement, sans autorisation. Bits du salon uniquement, hors timeout, filtrage d’adhésion et fils. Aucune écriture Discord. Une future restauration exige un nouveau contrôle de conflit." },
  de: { canSend: "Kanal-Senderecht vorher/nachher", botEdit: "Geprüfte Änderungsrechte des Bots", yes: "Ja", no: "Nein", saved: "Lokaler Plan gespeichert (10 Min.)", discarded: "Plan lokal verworfen.", matches_proposed: "Beobachtete Regel entspricht dem Vorschlag; Wirkung nicht zugeordnet.", conflict: "Konflikt: Beobachtete Regel weicht von beiden Zuständen ab.", unavailable: "Vorschau nicht verfügbar oder verweigert.", previous: "Vorherige SendMessages-Regel", before: "Vorherige Regel / exakte Wiederherstellung", planned: "Vorgeschlagene Regel", absent: "Nicht gesetzt", allow: "Erlauben", deny: "Verweigern", remove: "Keine Regel (neu erstellte Regel bei Wiederherstellung entfernen)", unchanged: "Bereits verweigert; keine Änderung vorgeschlagen.", stable: "Vorherige Regel unverändert.", scope: "Nur Vorschau, keine Autorisierung. Nur Kanalrechte, ohne Timeout, Mitgliedschaftsprüfung oder Threads. Kein Discord-Schreibzugriff. Wiederherstellung erfordert eine neue Konfliktprüfung." },
};

export async function handleQuarantinePreview(interaction: ChatInputCommandInteraction, storage: ReturnType<typeof openStorage>,
  signal: AbortSignal, current: () => boolean): Promise<void> {
  const language = interaction.locale === "fr" ? messages.fr : interaction.locale === "de" ? messages.de : messages.en;
  const guildId = interaction.guildId, bot = interaction.client.user;
  if (!guildId || !bot || !interaction.inGuild() || signal.aborted || !current() ||
      interaction.replied || interaction.deferred) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content = language.unavailable;
  try {
    const operation = interaction.options.getString("operation") ?? "preview";
    const member = interaction.options.getString("member") ?? null;
    const channel = interaction.options.getString("channel") ?? null;
    const id = interaction.options.getString("id") ?? null;
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const actor = interaction.user.id, rest = interaction.client.rest;
    if (!["preview", "save", "check", "discard"].includes(operation)) throw new Error("QUARANTINE_DENIED");
    if (operation === "check" || operation === "discard") {
      if (!isUuidV4(id) || member !== null || channel !== null ||
          !await isGuildOwner(rest, guildId, actor, bounded)) throw new Error("QUARANTINE_DENIED");
      const saved = storage.getQuarantinePlan(guildId, id);
      if (operation === "discard") {
        bounded.throwIfAborted();
        if (!current()) return;
        storage.discardQuarantinePlan(guildId, id);
        content = language.discarded;
      } else {
        const live = await inspectQuarantinePreview(rest, guildId, saved.channel_id, saved.member_id, actor, bot.id, bounded, undefined, true);
        bounded.throwIfAborted();
        if (!current()) return;
        storage.getQuarantinePlan(guildId, id);
        if (saved.joined_at !== null && (!live.rootChannel || live.joinedAt !== saved.joined_at)) {
          throw new Error("QUARANTINE_CONTEXT_CHANGED");
        }
        const state = compareRestriction(saved.before, saved.planned, live.before);
        content = [id, state === "unchanged" ? language.stable : language[state], language.scope].join("\n");
      }
    } else {
      if (id !== null || !isSnowflake(member) || !isSnowflake(channel)) throw new Error("QUARANTINE_DENIED");
      const plan = await inspectQuarantinePreview(rest, guildId, channel, member, actor, bot.id, bounded,
        operation === "save" ? (roles, admin, canEdit) => {
          if (admin || !canEdit || storage.hasExemption(guildId, "channel", channel) ||
              storage.hasExemption(guildId, "member", member) ||
              roles.some(role => storage.hasExemption(guildId, "role", role))) throw new Error("QUARANTINE_DENIED");
        } : undefined, operation === "save");
      bounded.throwIfAborted();
      if (!current()) return;
      if (operation === "save" && (!plan.targetCanSend || plan.targetCanSendAfter || (plan.rootChannel && !plan.joinedAt))) {
        throw new Error("QUARANTINE_DENIED");
      }
      const saved = operation === "save" ? storage.saveQuarantinePlan(guildId, channel, member, actor, plan.before,
        Date.now(), plan.joinedAt && plan.rootChannel ? {
          joined_at: plan.joinedAt, policy_revision: storage.getMemberPolicy(guildId).policy_revision,
        } : undefined) : null;
      const mask = (value: { allow: string; deny: string }) => "allow=" + value.allow + ", deny=" + value.deny;
      content = [
        ...(saved ? [language.saved + ": " + saved.plan_id] : []),
        language.canSend + ": " + (plan.targetCanSend ? language.yes : language.no) + " / " + (plan.targetCanSendAfter ? language.yes : language.no),
        language.botEdit + ": " + (plan.botCanEdit ? language.yes : language.no),
        language.previous + ": " + language[plan.previous],
        language.before + ": " + (plan.before === null ? language.remove : mask(plan.before)),
        language.planned + ": " + mask(plan.planned),
        ...(!plan.changed ? [language.unchanged] : []),
      language.scope,
      ].join("\n");
    }
  } catch { /* Do not disclose raw Discord responses. */ }
  if (!signal.aborted && current()) await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
