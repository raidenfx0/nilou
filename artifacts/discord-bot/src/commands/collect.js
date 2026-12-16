import { SlashCommandBuilder, EmbedBuilder, AttachmentBuilder } from "discord.js";
import { pendingDrops } from "../data/store.js";
import { withTx, applyDelta, addItem, getActiveBuffs, consumeCharge } from "../economy/core.js";
import { buffMultipliers } from "../economy/items.js";
import { getEmojiString } from "../utils/emojiCache.js";
import { NILOU_RED, FOOTER_MAIN, DIVIDER } from "../theme.js";

const E = (name, fallback) => getEmojiString(name) || fallback;

export const data = new SlashCommandBuilder()
  .setName("collect")
  .setDescription("Collect a Theater drop that appeared in this channel — first to act wins!");

export async function execute(interaction) {
  const channelId = interaction.channelId;
  const drop = pendingDrops.get(channelId);

  if (!drop || Date.now() > drop.expiry) {
    pendingDrops.delete(channelId);
    return interaction.reply({
      content: "💧 There's nothing to collect right now. Watch the channel for the next Theater drop!",
      ephemeral: true,
    });
  }

  // Claim it immediately to prevent race conditions
  pendingDrops.delete(channelId);

  const userId  = interaction.user.id;
  const guildId = interaction.guildId;

  let rewardText = "";

  await withTx(async (db) => {
    if (drop.type === "coins") {
      // A Padisarah Bouquet boosts the next coin drop you collect (and is only used up by one).
      let amount = drop.amount;
      let boosted = false;
      if ((await getActiveBuffs(userId, { db })).bouquet && await consumeCharge(userId, "bouquet", { db })) {
        amount = Math.round(amount * 1.5);
        boosted = true;
      }
      await applyDelta(userId, { coins: amount }, { reason: "drop", source: "collect", meta: { boosted }, db });
      rewardText = `💠 **+${amount.toLocaleString()} Coins**${boosted ? " *(Bouquet +50%!)*" : ""}`;
    } else if (drop.type === "tc") {
      await applyDelta(userId, { theater_credits: drop.amount }, { reason: "drop", source: "collect", db });
      rewardText = `🎟️ **+${drop.amount.toLocaleString()} Theater Credits**`;
    } else if (drop.type === "fame") {
      const m = buffMultipliers(await getActiveBuffs(userId, { db }));
      const fame = Math.round(drop.amount * m.fame);
      await applyDelta(userId, { fame }, { reason: "drop", source: "collect", db });
      rewardText = `🎭 **+${fame.toLocaleString()} Fame**${m.fame > 1 ? " *(Curtain Call!)*" : ""}`;
    } else if (drop.type === "item") {
      await addItem(userId, drop.itemId, 1, db);
      rewardText = `🎁 **${drop.itemName}** added to your inventory!`;
    }
  });

  // Delete the drop message
  if (drop.msgId) {
    try {
      const ch  = await interaction.guild.channels.fetch(channelId);
      const msg = await ch.messages.fetch(drop.msgId);
      await msg.delete();
    } catch {}
  }

  const embed = new EmbedBuilder()
    .setColor(NILOU_RED)
    .setTitle(`✦ You collected the Theater drop! ${E("NilouCheer", "🎉")}`)
    .setDescription(`${DIVIDER}\n${rewardText}\n\n${interaction.user} was first to the stage!\n${DIVIDER}`)
    .setFooter(FOOTER_MAIN)
    .setTimestamp();

  await interaction.reply({ embeds: [embed] });
}
