import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits } from "discord.js";
import {
  getMusicConnection,
  setScrobbleEnabled,
  getScrobbleSummaryChannel,
  setScrobbleSummaryChannel,
} from "../db/index.js";
import { NILOU_RED, FOOTER_GENSHIN, DIVIDER } from "../theme.js";

export const data = new SlashCommandBuilder()
  .setName("scrobble")
  .setDescription("Turn your Last.fm scrobbling on or off")
  .addStringOption((o) =>
    o.setName("mode")
      .setDescription("What to do")
      .setRequired(true)
      .addChoices(
        { name: "On", value: "on" },
        { name: "Off", value: "off" },
        { name: "Status", value: "status" },
        { name: "Clear summary channel (Manage Server)", value: "clear_channel" },
      ),
  )
  .addChannelOption((o) =>
    o.setName("channel")
      .setDescription("Optional (Manage Server): post scrobble summaries in this channel")
      .setRequired(false),
  );

function embed(title, body) {
  return new EmbedBuilder()
    .setColor(NILOU_RED)
    .setTitle(title)
    .setDescription(`${DIVIDER}\n${body}\n${DIVIDER}`)
    .setFooter(FOOTER_GENSHIN);
}

export async function execute(interaction) {
  const mode = interaction.options.getString("mode");
  const channel = interaction.options.getChannel("channel");
  const { guildId } = interaction;
  const canManage = Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
  const reply = (e) => interaction.reply({ embeds: [e], ephemeral: true });

  if (mode === "clear_channel") {
    if (!guildId || !canManage) return reply(embed("🚫 Not allowed", "You need the **Manage Server** permission to change the summary channel."));
    await setScrobbleSummaryChannel(guildId, null);
    return reply(embed("🧹 Summary channel cleared", "Scrobble summaries will no longer be posted in this server."));
  }

  const conn = await getMusicConnection(interaction.user.id);
  const linked = Boolean(conn?.lastfm_session_key);

  if (mode === "status") {
    const summaryId = guildId ? await getScrobbleSummaryChannel(guildId) : null;
    return reply(embed(
      "🎵 Scrobbling Status",
      `**Last.fm:** ${linked ? `linked as **${conn.lastfm_username}**` : "not linked, use **/connect**"}\n` +
      `**Scrobbling:** ${linked && conn.scrobble_enabled !== false ? "✅ on" : "❌ off"}\n` +
      `**Summary channel:** ${summaryId ? `<#${summaryId}>` : "none"}`,
    ));
  }

  if (mode === "on") {
    if (!linked) {
      return reply(embed(
        "🎵 Last.fm Not Connected",
        "You need to link your Last.fm account first.\n\nUse **/connect** then click **Link Last.fm** to authorize.",
      ));
    }
    if (channel) {
      if (!guildId || !canManage) {
        return reply(embed("🚫 Not allowed", "Setting a summary channel needs the **Manage Server** permission. Run **/scrobble on** without a channel to just turn on your own scrobbling."));
      }
      await setScrobbleSummaryChannel(guildId, channel.id);
    }
    await setScrobbleEnabled(interaction.user.id, true);
    return reply(embed(
      "✅ Scrobbling Enabled",
      "Tracks **you request** will be sent to your Last.fm profile, on every server.\n" +
      (channel ? `Scrobble summaries will be posted in ${channel}.\n` : "") +
      "This stays on until you turn it off, even after the bot restarts.",
    ));
  }

  await setScrobbleEnabled(interaction.user.id, false);
  return reply(embed("❌ Scrobbling Disabled", "Nothing you request will be sent to Last.fm until you run **/scrobble on** again."));
}
