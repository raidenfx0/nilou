import {
  SlashCommandBuilder, EmbedBuilder, ModalBuilder, LabelBuilder, ChannelType,
  RoleSelectMenuBuilder, ChannelSelectMenuBuilder, StringSelectMenuBuilder,
} from "discord.js";
import { NILOU_RED, FOOTER_MAIN, DIVIDER } from "../theme.js";
import { isAdmin, denyAdmin } from "../utils/adminCheck.js";
import {
  getMotmConfig, upsertMotmConfig, getActivityMonths, getUserChannels, getMonthTotalsByUser,
} from "../db/motm.js";
import {
  scorePoints, formatPoints, formatDuration, formatCount, monthKey, prevMonthKey,
  monthLabel, isMonthKey, nextMonthStartMs,
} from "../utils/motmScore.js";
import {
  getStandings, runAward, inspectMotmSetup, buildAnnouncement, MAX_CANDIDATES,
} from "../utils/motmAward.js";

const MEDAL = ["🥇", "🥈", "🥉"];
const place = (i) => MEDAL[i] ?? `**${i + 1}.**`;

export const data = new SlashCommandBuilder()
  .setName("motm")
  .setDescription("Member of the Month: monthly rewards for the most active members")
  .addSubcommand((s) => s.setName("setup").setDescription("Choose the role, the ignored (blacklist) role and the announcement channel"))
  .addSubcommand((s) => s.setName("leaderboard").setDescription("See who is leading the month")
    .addStringOption((o) => o.setName("month").setDescription("Month to view (default: this month)").setAutocomplete(true)))
  .addSubcommand((s) => s.setName("stats").setDescription("See your activity points (or someone else's)")
    .addUserOption((o) => o.setName("user").setDescription("Member to look up (default: you)"))
    .addStringOption((o) => o.setName("month").setDescription("Month to view (default: this month)").setAutocomplete(true)))
  .addSubcommand((s) => s.setName("preview").setDescription("Preview who would win right now and the announcement (admins)"))
  .addSubcommand((s) => s.setName("award").setDescription("Award the role now using this month's standings so far (admins)"));

export async function autocomplete(interaction) {
  const typed = String(interaction.options.getFocused() || "").toLowerCase();
  const months = new Set([monthKey(Date.now()), ...(await getActivityMonths(interaction.guildId).catch(() => []))]);
  const choices = [...months].sort().reverse()
    .map((m) => ({ name: monthLabel(m), value: m }))
    .filter((c) => c.name.toLowerCase().includes(typed) || c.value.includes(typed))
    .slice(0, 25);
  await interaction.respond(choices);
}

export async function execute(interaction) {
  if (!interaction.inGuild()) {
    return interaction.reply({ content: "🌸 Member of the Month only works inside a server.", ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const adminOnly = sub === "setup" || sub === "preview" || sub === "award";
  if (adminOnly && !isAdmin(interaction.member)) return denyAdmin(interaction);

  switch (sub) {
    case "setup": return showSetupModal(interaction);
    case "leaderboard": return showLeaderboard(interaction);
    case "stats": return showStats(interaction);
    case "preview": return showPreview(interaction);
    case "award": return manualAward(interaction);
  }
}

// ─── setup ───────────────────────────────────────────────────────────────────

async function showSetupModal(interaction) {
  const cfg = await getMotmConfig(interaction.guildId);

  const role = new RoleSelectMenuBuilder().setCustomId("role")
    .setPlaceholder("Role given to the winner").setMinValues(1).setMaxValues(1).setRequired(true);
  if (cfg?.role_id) role.setDefaultRoles(cfg.role_id);

  const blacklist = new RoleSelectMenuBuilder().setCustomId("blacklist")
    .setPlaceholder("Optional: members with this role are ignored").setMinValues(0).setMaxValues(1).setRequired(false);
  if (cfg?.blacklist_role_id) blacklist.setDefaultRoles(cfg.blacklist_role_id);

  const channel = new ChannelSelectMenuBuilder().setCustomId("channel")
    .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
    .setPlaceholder("Where the winner is announced").setMinValues(1).setMaxValues(1).setRequired(true);
  if (cfg?.channel_id) channel.setDefaultChannels(cfg.channel_id);

  const enabled = cfg ? cfg.enabled : true;
  const status = new StringSelectMenuBuilder().setCustomId("status").setRequired(true).addOptions(
    { label: "Enabled", value: "on", description: "Award the role on the 1st of every month", default: enabled },
    { label: "Paused", value: "off", description: "Keep tracking activity but don't award", default: !enabled },
  );

  const modal = new ModalBuilder().setCustomId("motm:setup").setTitle("Member of the Month").addLabelComponents(
    new LabelBuilder().setLabel("Winner role").setDescription("Given to the most active member, then taken back next month").setRoleSelectMenuComponent(role),
    new LabelBuilder().setLabel("Blacklist role").setDescription("Activity from members with this role is ignored").setRoleSelectMenuComponent(blacklist),
    new LabelBuilder().setLabel("Announcement channel").setChannelSelectMenuComponent(channel),
    new LabelBuilder().setLabel("Monthly award").setStringSelectMenuComponent(status),
  );
  return interaction.showModal(modal);
}

/** Routed from index.js for customId "motm:setup". */
export async function handleMotmModal(interaction) {
  if (interaction.customId !== "motm:setup") return false;
  if (!interaction.inGuild() || !isAdmin(interaction.member)) {
    await denyAdmin(interaction);
    return true;
  }
  const { guild } = interaction;
  const roleId = interaction.fields.getSelectedRoles("role", true).first()?.id;
  const blacklistRoleId = interaction.fields.getSelectedRoles("blacklist", false)?.first()?.id ?? null;
  const channelId = interaction.fields.getSelectedChannels("channel", true).first()?.id;
  const enabled = interaction.fields.getStringSelectValues("status")[0] !== "off";

  const settings = { roleId, blacklistRoleId, channelId, enabled };
  const { fatal, warnings } = inspectMotmSetup(guild, settings);
  if (fatal.length) {
    await interaction.reply({
      embeds: [new EmbedBuilder().setColor(NILOU_RED).setTitle("❌ Couldn't save")
        .setDescription(fatal.map((p) => `• ${p}`).join("\n")).setFooter(FOOTER_MAIN)],
      ephemeral: true,
    });
    return true;
  }

  // A server setting this up mid-month starts at the next 1st: mark last month as handled.
  await upsertMotmConfig(guild.id, settings, prevMonthKey(Date.now()));

  const nextTs = Math.floor(nextMonthStartMs(Date.now()) / 1000);
  const embed = new EmbedBuilder()
    .setColor(NILOU_RED)
    .setTitle("✅ Member of the Month saved")
    .addFields(
      { name: "Winner role", value: `<@&${roleId}>`, inline: true },
      { name: "Blacklist role", value: blacklistRoleId ? `<@&${blacklistRoleId}>` : "None", inline: true },
      { name: "Announcements", value: `<#${channelId}>`, inline: true },
      { name: "Status", value: enabled ? "Enabled" : "Paused", inline: true },
      { name: "Next award", value: `<t:${nextTs}:F>\n(<t:${nextTs}:R>)`, inline: true },
      { name: "How points work", value: "`√messages × 25  +  voice hours × 10`", inline: false },
    )
    .setFooter(FOOTER_MAIN);
  if (warnings.length) {
    embed.addFields({ name: "⚠️ Needs attention", value: warnings.map((w) => `• ${w}`).join("\n") });
  }
  await interaction.reply({ embeds: [embed], ephemeral: true });
  return true;
}

// ─── views ───────────────────────────────────────────────────────────────────

function pickMonth(interaction) {
  const raw = interaction.options.getString("month");
  if (!raw) return monthKey(Date.now());
  return isMonthKey(raw) ? raw : null;
}

async function showLeaderboard(interaction) {
  const month = pickMonth(interaction);
  if (!month) return interaction.reply({ content: "🌸 Use the format `YYYY-MM`, e.g. `2026-11`.", ephemeral: true });
  await interaction.deferReply();

  const cfg = await getMotmConfig(interaction.guildId);
  const { eligible, activeMembers } = await getStandings(interaction.guild, cfg, month, { limit: 10 });

  const embed = new EmbedBuilder().setColor(NILOU_RED).setTitle(`🏆 Member of the Month · ${monthLabel(month)}`).setFooter(FOOTER_MAIN);
  if (!eligible.length) {
    embed.setDescription("No activity recorded for this month yet. Chat and hop in voice to get on the board!");
  } else {
    embed.setDescription(eligible.map((r, i) =>
      `${place(i)} <@${r.userId}> · **${formatPoints(r.total)}** pts\n` +
      `╰ 💬 ${formatCount(r.messages)} · 🎙️ ${formatDuration(r.voiceMs)}`).join("\n"));
    embed.addFields({
      name: "How points work",
      value: `${DIVIDER}\n\`√messages × 25  +  voice hours × 10\`\n${formatCount(activeMembers)} members active this month`,
    });
  }
  return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function showStats(interaction) {
  const month = pickMonth(interaction);
  if (!month) return interaction.reply({ content: "🌸 Use the format `YYYY-MM`, e.g. `2026-11`.", ephemeral: true });
  const user = interaction.options.getUser("user") ?? interaction.user;
  if (user.bot) return interaction.reply({ content: "🌸 Bots aren't part of Member of the Month.", ephemeral: true });
  await interaction.deferReply();

  const cfg = await getMotmConfig(interaction.guildId);
  const totals = (await getMonthTotalsByUser(interaction.guildId, month)).find((t) => t.userId === user.id);
  const s = scorePoints(totals?.messages ?? 0, totals?.voiceMs ?? 0);

  const { eligible, ignored } = await getStandings(interaction.guild, cfg, month, { limit: MAX_CANDIDATES });
  const idx = eligible.findIndex((r) => r.userId === user.id);
  const skipped = ignored.find((r) => r.userId === user.id);
  let rank = "Not ranked yet";
  if (idx >= 0) rank = `#${idx + 1}`;
  else if (skipped?.reason === "blacklisted") rank = "Ignored (blacklisted)";
  else if (s.total > 0) rank = `Outside the top ${MAX_CANDIDATES}`;

  const channels = totals ? await getUserChannels(interaction.guildId, user.id, month, 3) : [];
  const embed = new EmbedBuilder()
    .setColor(NILOU_RED)
    .setAuthor({ name: `${user.displayName ?? user.username} · ${monthLabel(month)}`, iconURL: user.displayAvatarURL({ size: 64 }) })
    .setTitle(`${formatPoints(s.total)} points`)
    .addFields(
      { name: "💬 Messages", value: `${formatCount(s.messages)}\n+${formatPoints(s.text)} pts`, inline: true },
      { name: "🎙️ Voice time", value: `${formatDuration(s.voiceMs)}\n+${formatPoints(s.voice)} pts`, inline: true },
      { name: "Rank", value: rank, inline: true },
    )
    .setFooter(FOOTER_MAIN);
  if (channels.length) {
    embed.addFields({
      name: "Top channels",
      value: channels.map((c) => `<#${c.channelId}> · ${c.messages ? `${formatCount(c.messages)} msgs` : formatDuration(c.voiceMs)}`).join("\n"),
    });
  }
  return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

// ─── admin tools ─────────────────────────────────────────────────────────────

async function showPreview(interaction) {
  await interaction.deferReply({ ephemeral: true });
  const cfg = await getMotmConfig(interaction.guildId);
  if (!cfg?.role_id || !cfg.channel_id) {
    return interaction.editReply("🌸 Member of the Month isn't set up yet. Run `/motm setup` first.");
  }
  const month = monthKey(Date.now());
  const { eligible } = await getStandings(interaction.guild, cfg, month, { limit: 4 });
  if (!eligible.length) {
    return interaction.editReply("🌸 Nobody has eligible activity this month yet, so there would be no winner.");
  }
  const announcement = buildAnnouncement({ winner: eligible[0], roleId: cfg.role_id, month, runnersUp: eligible.slice(1), kind: "manual" });
  const nextTs = Math.floor(nextMonthStartMs(Date.now()) / 1000);
  return interaction.editReply({
    content: `**Preview.** If the month ended now, this is what would be posted in <#${cfg.channel_id}>. The real award is on <t:${nextTs}:F>.`,
    embeds: announcement.embeds,
    allowedMentions: { parse: [] },
  });
}

const AWARD_MESSAGES = {
  not_configured: () => "🌸 Member of the Month isn't set up yet. Run `/motm setup` first.",
  no_winner: () => "🌸 Nobody has eligible activity this month yet, so nobody was awarded.",
  misconfigured: (r) => `🌸 I can't award yet:\n${r.problems.map((p) => `• ${p}`).join("\n")}`,
  failed: (r) => `🌸 The award didn't complete: ${r.error}`,
};

async function manualAward(interaction) {
  await interaction.deferReply({ ephemeral: true });
  const res = await runAward(interaction.client, interaction.guildId, { kind: "manual" });
  if (res.status === "awarded") {
    const cfg = await getMotmConfig(interaction.guildId);
    return interaction.editReply(
      `✅ <@${res.winner.userId}> now has <@&${cfg.role_id}> with **${formatPoints(res.winner.total)} points**` +
      `${res.announced ? ` and the announcement is in <#${cfg.channel_id}>` : ", but I couldn't post the announcement. Check my channel permissions"}.\n` +
      "The automatic award on the 1st still runs as normal and will pass the role on.",
    );
  }
  const render = AWARD_MESSAGES[res.status];
  return interaction.editReply(render ? render(res) : `🌸 Nothing was awarded (${res.status}).`);
}
