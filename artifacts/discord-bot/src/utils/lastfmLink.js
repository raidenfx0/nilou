/**
 * Last.fm account linking for Discord users (token flow, no web callback needed).
 *
 *   1. "Link Last.fm" button  -> bot fetches a request token and shows an
 *                                 "Authorize on Last.fm" link button.
 *   2. User clicks Allow on Last.fm, then presses "I've authorized".
 *   3. Bot exchanges the token for a permanent session key and stores it.
 *
 * Tokens live 60 minutes and can be used once. Pending tokens are kept in memory;
 * if the bot restarts mid-link the user simply presses "Link Last.fm" again.
 */
import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import * as lastfm from "./lastfm.js";
import { setLastFmConnection, clearLastFmConnection } from "../db/index.js";
import { NILOU_RED, FOOTER_GENSHIN, DIVIDER } from "../theme.js";

const TOKEN_TTL_MS = 55 * 60_000; // Last.fm tokens last 60 minutes; stop a little early
const pending = new Map(); // userId -> { token, expiresAt }

export const LASTFM_BUTTON_IDS = ["connect_lastfm", "connect_lastfm_done", "connect_lastfm_unlink"];

function prunePending() {
  const t = Date.now();
  for (const [userId, p] of pending) if (p.expiresAt < t) pending.delete(userId);
}

export async function startLastFmLink(interaction) {
  if (!lastfm.isConfigured()) {
    return interaction.reply({ content: "❌ Last.fm isn't configured on this bot yet.", ephemeral: true });
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    prunePending();
    const token = await lastfm.getToken();
    pending.set(interaction.user.id, { token, expiresAt: Date.now() + TOKEN_TTL_MS });

    const embed = new EmbedBuilder()
      .setColor(NILOU_RED)
      .setTitle("🎵 Link Last.fm")
      .setDescription(
        `${DIVIDER}\n` +
        `**1.** Press **Authorize on Last.fm** and click *Allow access*.\n` +
        `**2.** Come back here and press **I've authorized**.\n\n` +
        `*If you pressed Link more than once, use the newest link.*\n` +
        `${DIVIDER}`,
      )
      .setFooter(FOOTER_GENSHIN);

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel("Authorize on Last.fm").setStyle(ButtonStyle.Link).setURL(lastfm.getAuthUrl(token)),
      new ButtonBuilder().setCustomId("connect_lastfm_done").setLabel("I've authorized").setStyle(ButtonStyle.Success),
    );
    await interaction.editReply({ embeds: [embed], components: [row] });
  } catch (err) {
    console.error("❌ Last.fm link start failed:", err.message);
    await interaction.editReply({
      content: "❌ I couldn't reach Last.fm right now. Please try again in a moment.",
      embeds: [],
      components: [],
    });
  }
}

export async function finishLastFmLink(interaction) {
  const userId = interaction.user.id;
  const entry = pending.get(userId);
  if (!entry || entry.expiresAt < Date.now()) {
    pending.delete(userId);
    return interaction.reply({
      content: "⌛ That link request expired. Use **/connect** and press **Link Last.fm** to start again.",
      ephemeral: true,
    });
  }

  await interaction.deferUpdate();
  try {
    const session = await lastfm.getSession(entry.token);
    await setLastFmConnection(userId, session.name, session.key);
    pending.delete(userId);

    const embed = new EmbedBuilder()
      .setColor(NILOU_RED)
      .setTitle("✅ Last.fm Linked")
      .setDescription(
        `${DIVIDER}\n` +
        `Linked as **${session.name}**.\n\n` +
        `Scrobbling is **on**: tracks you request will be sent to your profile.\n` +
        `Use **/scrobble off** any time to opt out.\n` +
        `${DIVIDER}`,
      )
      .setFooter(FOOTER_GENSHIN);
    await interaction.editReply({ embeds: [embed], components: [] });
  } catch (err) {
    if (err.code === lastfm.ERR.UNAUTHORIZED_TOKEN) {
      // Keep the buttons so they can authorise and press again.
      return interaction.followUp({
        content: "⏳ Last.fm hasn't received your approval yet. Press **Authorize on Last.fm**, click *Allow access*, then press **I've authorized** again.",
        ephemeral: true,
      });
    }
    if (err.code === lastfm.ERR.TOKEN_EXPIRED) {
      pending.delete(userId);
      return interaction.editReply({
        content: "⌛ That link expired. Use **/connect** and press **Link Last.fm** to start again.",
        embeds: [],
        components: [],
      });
    }
    console.error("❌ Last.fm link finish failed:", err.message);
    return interaction.followUp({
      content: "❌ Something went wrong while linking. Please try again in a moment.",
      ephemeral: true,
    });
  }
}

export async function unlinkLastFm(interaction) {
  await clearLastFmConnection(interaction.user.id);
  pending.delete(interaction.user.id);
  return interaction.reply({
    content: "🔌 Last.fm unlinked. To also revoke Nilou's access, remove it at last.fm/settings/applications.",
    ephemeral: true,
  });
}

/** Routes the three Last.fm buttons. Returns true if the interaction was handled. */
export async function handleLastFmButton(interaction) {
  switch (interaction.customId) {
    case "connect_lastfm":        await startLastFmLink(interaction);  return true;
    case "connect_lastfm_done":   await finishLastFmLink(interaction); return true;
    case "connect_lastfm_unlink": await unlinkLastFm(interaction);     return true;
    default: return false;
  }
}
