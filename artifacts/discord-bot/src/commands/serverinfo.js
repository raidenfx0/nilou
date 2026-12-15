import { ChannelType, SlashCommandBuilder } from "discord.js";
import { dim, picture, section, say, text, view } from "../ui/kit.js";

export const data = new SlashCommandBuilder()
  .setName("serverinfo")
  .setDescription("View information about this server");

const VERIFICATION = ["None", "Low", "Medium", "High", "Very high"];

/** The message, built from plain values so it can be tested without Discord. */
export function serverinfoMessage({
  name, description, icon, banner, ownerId, createdAt, members,
  roles, text: textChannels, voice, categories, verification, boostTier, boosts, id,
}) {
  const stamp = Math.floor(createdAt / 1000);
  const n = (value) => Number(value).toLocaleString("en-US");
  return view([
    section(`**${name}**\n${dim(description || "No description set")}`, { art: icon }),
    text(`Owned by <@${ownerId}> · created <t:${stamp}:R>`),
    text(
      `**${n(members)}** members · **${n(textChannels)}** text · **${n(voice)}** voice · ` +
        `**${n(categories)}** categories · **${n(roles)}** roles`,
    ),
    text(`Verification **${verification}** · Boost **tier ${boostTier}** (${n(boosts)} boosts)`),
    banner && picture(banner, `${name} banner`),
    text(dim(`ID ${id}`)),
  ]);
}

export async function execute(interaction) {
  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply({ ...say("🌸 This command only works inside a server."), ephemeral: true });
    return;
  }
  await guild.fetch();

  const count = (type) => guild.channels.cache.filter((c) => c.type === type).size;
  await interaction.reply(
    serverinfoMessage({
      name: guild.name,
      description: guild.description,
      icon: guild.iconURL({ size: 256, extension: "png" }),
      banner: guild.bannerURL({ size: 1024 }),
      ownerId: guild.ownerId,
      createdAt: guild.createdTimestamp,
      members: guild.memberCount,
      roles: Math.max(0, guild.roles.cache.size - 1), // everyone is not counted
      text: count(ChannelType.GuildText),
      voice: count(ChannelType.GuildVoice) + count(ChannelType.GuildStageVoice),
      categories: count(ChannelType.GuildCategory),
      verification: VERIFICATION[guild.verificationLevel] ?? "Unknown",
      boostTier: guild.premiumTier,
      boosts: guild.premiumSubscriptionCount ?? 0,
      id: guild.id,
    }),
  );
}
