import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import { inspectQuarantinePreview } from "../enforcement/quarantine-preview.js";

const messages = {
  en: { unavailable: "Preview unavailable or denied.", previous: "Previous SendMessages overwrite", before: "Previous overwrite / exact restoration", planned: "Proposed overwrite", absent: "Absent", allow: "Allow", deny: "Deny", remove: "No overwrite (remove newly created overwrite on restoration)", unchanged: "Already denied; no change proposed.", scope: "Preview only, not authorization or effective permission assessment. One text channel, no threads. No Discord write. Future restoration requires a fresh conflict check." },
  fr: { unavailable: "Aperçu indisponible ou refusé.", previous: "Règle SendMessages précédente", before: "Règle précédente / restauration exacte", planned: "Règle proposée", absent: "Absente", allow: "Autoriser", deny: "Refuser", remove: "Aucune règle (supprimer la règle créée lors de la restauration)", unchanged: "Déjà refusé ; aucun changement proposé.", scope: "Aperçu uniquement, ni autorisation ni calcul des permissions effectives. Un salon textuel, hors fils. Aucune écriture Discord. Une future restauration exige un nouveau contrôle de conflit." },
  de: { unavailable: "Vorschau nicht verfügbar oder verweigert.", previous: "Vorherige SendMessages-Regel", before: "Vorherige Regel / exakte Wiederherstellung", planned: "Vorgeschlagene Regel", absent: "Nicht gesetzt", allow: "Erlauben", deny: "Verweigern", remove: "Keine Regel (neu erstellte Regel bei Wiederherstellung entfernen)", unchanged: "Bereits verweigert; keine Änderung vorgeschlagen.", scope: "Nur Vorschau, keine Autorisierung oder Berechnung effektiver Rechte. Ein Textkanal, keine Threads. Kein Discord-Schreibzugriff. Wiederherstellung erfordert eine neue Konfliktprüfung." },
};

export async function handleQuarantinePreview(interaction: ChatInputCommandInteraction,
  signal: AbortSignal, current: () => boolean): Promise<void> {
  const language = interaction.locale === "fr" ? messages.fr : interaction.locale === "de" ? messages.de : messages.en;
  const guildId = interaction.guildId, bot = interaction.client.user;
  if (!guildId || !bot || !interaction.inGuild() || signal.aborted || !current() ||
      interaction.replied || interaction.deferred) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let content = language.unavailable;
  try {
    const member = interaction.options.getString("member", true);
    const channel = interaction.options.getString("channel", true);
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const plan = await inspectQuarantinePreview(interaction.client.rest, guildId, channel,
      member, interaction.user.id, bot.id, bounded);
    bounded.throwIfAborted();
    if (!current()) return;
    const mask = (value: { allow: string; deny: string }) => "allow=" + value.allow + ", deny=" + value.deny;
    content = [
      language.previous + ": " + language[plan.previous],
      language.before + ": " + (plan.before === null ? language.remove : mask(plan.before)),
      language.planned + ": " + mask(plan.planned),
      ...(!plan.changed ? [language.unchanged] : []),
      language.scope,
    ].join("\n");
  } catch { /* Do not disclose raw Discord responses. */ }
  if (!signal.aborted && current()) await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
