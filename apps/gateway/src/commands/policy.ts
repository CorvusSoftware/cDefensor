import { MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import type { openStorage } from "../persistence/storage.js";
import { isGuildOwner } from "../permissions/access.js";

const messages = {
  en: { denied: "Only the server owner can manage policies.", unavailable: "Policy unavailable.", conflict: "Policy changed. Read the current revision and try again.", saved: "Policy saved.", revision: "Revision", mode: "Mode", disabled: "Disabled", observe: "Observe", threshold: "Joins", window: "Window (s)", scope: "Configuration only; raid detection is not active yet." },
  fr: { denied: "Seul le propriétaire peut gérer les politiques.", unavailable: "Politique indisponible.", conflict: "La politique a changé. Consultez la révision actuelle puis réessayez.", saved: "Politique enregistrée.", revision: "Révision", mode: "Mode", disabled: "Désactivé", observe: "Observation", threshold: "Arrivées", window: "Fenêtre (s)", scope: "Configuration uniquement ; la détection des raids n'est pas encore active." },
  de: { denied: "Nur der Servereigentümer kann Richtlinien verwalten.", unavailable: "Richtlinie nicht verfügbar.", conflict: "Richtlinie geändert. Aktuelle Revision abrufen und erneut versuchen.", saved: "Richtlinie gespeichert.", revision: "Revision", mode: "Modus", disabled: "Deaktiviert", observe: "Beobachtung", threshold: "Beitritte", window: "Zeitfenster (s)", scope: "Nur Konfiguration; Raid-Erkennung noch nicht aktiv." },
};

export async function handlePolicy(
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
    const revision = interaction.options.getInteger("revision");
    const mode = interaction.options.getString("mode");
    const threshold = interaction.options.getInteger("threshold");
    const window = interaction.options.getInteger("window");
    if (operation === "status") {
      if ([revision, mode, threshold, window].some((value) => value !== null)) throw new Error("INVALID_MEMBER_POLICY");
    } else if (operation !== "set" || revision === null || mode === null || threshold === null || window === null) {
      throw new Error("INVALID_MEMBER_POLICY");
    }
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const owner = await isGuildOwner(interaction.client.rest, guildId, interaction.user.id, bounded);
    bounded.throwIfAborted();
    if (!current()) return;
    if (!owner) {
      content = language.denied;
    } else {
      const policy = operation === "set" && revision !== null && mode !== null && threshold !== null && window !== null
        ? storage.setMemberPolicy(guildId, revision, mode, threshold, window)
        : storage.getMemberPolicy(guildId);
      content = [
        ...(operation === "set" ? [language.saved] : []),
        language.revision + ": " + policy.policy_revision,
        language.mode + ": " + language[policy.raid_mode],
        language.threshold + ": " + policy.join_threshold,
        language.window + ": " + policy.window_seconds,
        language.scope,
      ].join("\n");
    }
  } catch (error) {
    if (error instanceof Error && error.message === "POLICY_REVISION_CONFLICT") content = language.conflict;
  }
  if (!signal.aborted && current()) await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
