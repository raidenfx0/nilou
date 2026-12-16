import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { NILOU_RED, FOOTER_MAIN } from "../theme.js";
import { getAccount, getEquipment, getActiveBuffs, consumeCharge, claimKeyCooldown, releaseKeyCooldown, peekKeyCooldown } from "../economy/core.js";
import { progressFor } from "../economy/progress.js";
import { gearSummary } from "../economy/items.js";
import { cleanEquipment } from "../economy/battle/sprites.js";
import { renderBattleCard } from "../economy/battle/card.js";
import { createBattleManager, QUEUE_TIMEOUT_MS } from "../economy/battle/manager.js";
import * as store from "../economy/battle/store.js";
import { STAKE_TIERS, MIN_STAKE_LEVEL, MAX_STAKE_SHARE, BATTLE_TAX, PAIR_LIMIT, DAILY_REWARDED, REWARDS } from "../economy/battle/store.js";
import { queuePayload, BUTTON_PREFIX } from "../economy/battle/ui.js";
import { MOVE_INFO, ROUNDS } from "../economy/battle/engine.js";

const MIN_ACCOUNT_DAYS = 7;
const QUEUE_COOLDOWN_MS = 15_000;
const LOCK_KEY = "gamble_lock";

/** Consume one charge of each battle potion the dancer had active; resolves which ones applied. */
async function consumeBuffs(userId, flags) {
  const used = {};
  for (const buff of ["spotlight", "tonic"]) if (flags[buff]) used[buff] = await consumeCharge(userId, buff);
  return used;
}

export const manager = createBattleManager({ store, render: renderBattleCard, consumeBuffs });

export const data = new SlashCommandBuilder()
  .setName("battle")
  .setDescription("Dance battles against dancers from any server 💃")
  .addSubcommand((s) => s.setName("queue").setDescription("Find a dance partner (15s cooldown)")
    .addIntegerOption((o) => o.setName("stake").setDescription("Coins each dancer puts up (winner takes the pot)")
      .addChoices(...STAKE_TIERS.map((n) => ({ name: n === 0 ? "Friendly (no stake)" : `${n.toLocaleString()} coins`, value: n })))))
  .addSubcommand((s) => s.setName("cancel").setDescription("Stop searching for a partner"))
  .addSubcommand((s) => s.setName("stats").setDescription("See a dancer's battle record")
    .addUserOption((o) => o.setName("user").setDescription("Whose record (default: yours)")))
  .addSubcommand((s) => s.setName("top").setDescription("The highest-rated dancers"))
  .addSubcommand((s) => s.setName("rules").setDescription("How dance battles work"));

const cleanName = (n) => String(n ?? "").replace(/[*_~|`\\<>@#]/g, "").trim().slice(0, 24) || "Dancer";

async function profileFor(userId) {
  const [account, equipment, buffs, stats] = await Promise.all([getAccount(userId), getEquipment(userId), getActiveBuffs(userId), store.getStats(userId)]);
  const p = progressFor(account.exp);
  return {
    account,
    profile: {
      level: p.level, rank: p.rank, rating: stats.rating,
      equipment: cleanEquipment(equipment), gear: gearSummary(equipment),
      buffs: { spotlight: Boolean(buffs.spotlight), tonic: Boolean(buffs.tonic) },
    },
  };
}

const reply = (interaction, content) => interaction.reply({ content, ephemeral: true });

export async function execute(interaction) {
  const sub = interaction.options.getSubcommand();
  const userId = interaction.user.id;

  if (sub === "rules") return showRules(interaction);
  if (sub === "stats") return showStats(interaction);
  if (sub === "top") return showTop(interaction);

  if (sub === "cancel") {
    return (await manager.cancel(userId))
      ? reply(interaction, "🌸 Search cancelled.")
      : reply(interaction, "🌸 You're not searching for a partner right now.");
  }

  // ── queue ──
  const stake = interaction.options.getInteger("stake") ?? 0;
  if (manager.isBusy(userId)) return reply(interaction, "🌸 You're already searching or dancing. Finish that first!");

  if (stake > 0) {
    const locked = await peekKeyCooldown(userId, LOCK_KEY);
    if (locked > 0) return reply(interaction, `🔒 You locked yourself out of gambling, which includes staked battles. It ends <t:${Math.ceil((Date.now() + locked) / 1000)}:R>. Friendly matches are still open!`);
    const { account } = await profileFor(userId);
    if (account.level < MIN_STAKE_LEVEL) return reply(interaction, `🌸 Staked battles unlock at **level ${MIN_STAKE_LEVEL}**. Friendly matches are open to everyone!`);
    if ((Date.now() - interaction.user.createdTimestamp) / 86_400_000 < MIN_ACCOUNT_DAYS) return reply(interaction, `🌸 Discord accounts under **${MIN_ACCOUNT_DAYS} days** old can only dance friendly matches.`);
    if (account.coins < stake) return reply(interaction, `❌ You need **${stake.toLocaleString()}** 💠 for that stake but have **${account.coins.toLocaleString()}**.`);
    const max = Math.floor(account.coins * MAX_STAKE_SHARE);
    if (stake > max) return reply(interaction, `🎲 You can stake at most **${Math.round(MAX_STAKE_SHARE * 100)}%** of your coins: **${max.toLocaleString()}** 💠 right now.`);
  }

  const cd = await claimKeyCooldown(userId, "battle", QUEUE_COOLDOWN_MS);
  if (!cd.ok) return reply(interaction, `⏳ Catch your breath! Try again in **${Math.ceil(cd.remainingMs / 1000)}s**.`);

  await interaction.deferReply();
  const name = cleanName(interaction.member?.displayName ?? interaction.user.displayName ?? interaction.user.username);
  // Show the "searching" message first: if a partner is found instantly, the battle card replaces it.
  await interaction.editReply(queuePayload({ stake, name, expiresAtMs: Date.now() + QUEUE_TIMEOUT_MS }));

  const { profile } = await profileFor(userId);
  const result = await manager.join({
    userId, name, stake, guildId: interaction.guildId, channelId: interaction.channelId, profile,
    endpoint: { update: (p) => interaction.editReply(p), remove: () => interaction.deleteReply() },
  });
  if (result.status === "busy" || result.status === "short") {
    await releaseKeyCooldown(userId, "battle");
    await interaction.editReply({ content: result.status === "busy" ? "🌸 You're already searching or dancing." : "🌸 You no longer have enough coins for that stake.", embeds: [], components: [] });
  }
}

// ── buttons: "bt:<battleId>:<move>" and "bt:cancel" ──
export async function handleBattleButton(interaction) {
  const [, rest, move] = interaction.customId.split(":");
  if (rest === "cancel") {
    const ok = await manager.cancel(interaction.user.id);
    return interaction.reply({ content: ok ? "🌸 Search cancelled." : "🌸 You weren't searching.", ephemeral: true });
  }
  await interaction.deferUpdate().catch(() => {});                 // acknowledge now; the card updates itself
  const res = await manager.handleMove(rest, interaction.user.id, move);
  if (res.ok) return;
  const why = {
    not_yours: "🌸 This isn't your battle. Join one with `/battle queue`!",
    over: "🌸 This battle is over.",
    already: "🔒 You've already locked in a move this round.",
    not_open: "⏳ Wait for the next round to open!",
    bad_move: "🌸 That move doesn't exist.",
  }[res.reason] ?? "🌸 Couldn't do that.";
  await interaction.followUp({ content: why, ephemeral: true }).catch(() => {});
}

async function showStats(interaction) {
  const user = interaction.options.getUser("user") ?? interaction.user;
  const s = await store.getStats(user.id);
  const total = s.wins + s.losses + s.draws;
  const embed = new EmbedBuilder().setColor(NILOU_RED)
    .setTitle(`✦ ${user.displayName ?? user.username}'s Dance Record 💃`)
    .setThumbnail(user.displayAvatarURL({ size: 128 }))
    .setDescription(total === 0
      ? "No battles yet. Join the stage with `/battle queue`!"
      : `**${s.wins}**W · **${s.losses}**L · **${s.draws}**D · **${Math.round((s.wins / total) * 100)}%** wins\n` +
        `Rating **${s.rating}** · win streak **${s.streak}** (best **${s.bestStreak}**)`)
    .setFooter(FOOTER_MAIN);
  return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function showTop(interaction) {
  const rows = await store.topRatings(10);
  const medals = ["🥇", "🥈", "🥉"];
  const embed = new EmbedBuilder().setColor(NILOU_RED).setTitle("✦ Top Dancers 💃")
    .setDescription(rows.length
      ? rows.map((r, i) => `${medals[i] ?? `**${i + 1}.**`} <@${r.userId}> · **${r.rating}** · ${r.wins}W ${r.losses}L`).join("\n")
      : "Nobody has danced enough battles yet. Be the first!")
    .setFooter(FOOTER_MAIN);
  return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

function showRules(interaction) {
  const embed = new EmbedBuilder().setColor(NILOU_RED)
    .setTitle("✦ How Dance Battles Work 💃")
    .setDescription(
      `Dancers from **any server** are matched live. Each round you both secretly pick a move:\n` +
      `${MOVE_INFO.spin.emoji} **Spin** beats ${MOVE_INFO.leap.emoji} **Leap**, ${MOVE_INFO.leap.emoji} **Leap** beats ${MOVE_INFO.flourish.emoji} **Flourish**, ${MOVE_INFO.flourish.emoji} **Flourish** beats ${MOVE_INFO.spin.emoji} **Spin**.\n` +
      `Win the round to hit; the same move is a clash and you both take a little. Win rounds in a row for a **combo**. Read your opponent's habits!\n\n` +
      `**${ROUNDS} rounds** max, then the dancer with more HP wins. Miss two rounds in a row and you forfeit.\n\n` +
      `**Gear** from \`/economy shop\` (wear it with \`/loadout\`) adds Grace (damage), Poise (sidestep), Rhythm (crits) and Vitality (HP), and some items have perks. Potions from \`/economy use\` last 3 battles.\n\n` +
      `**Stakes:** both dancers put up coins and the winner takes the pot minus a **${Math.round(BATTLE_TAX * 100)}%** tax. Draws return everything. Staked battles need level ${MIN_STAKE_LEVEL}+ and stakes can be at most ${Math.round(MAX_STAKE_SHARE * 100)}% of your coins.\n` +
      `**Rewards:** wins pay ${REWARDS.win.exp} EXP and ${REWARDS.win.fame} fame (friendly wins ${REWARDS.friendlyWin.exp} / ${REWARDS.friendlyWin.fame}), up to ${DAILY_REWARDED} battles a day. The same two dancers only affect each other's rating ${PAIR_LIMIT} times a day.`,
    )
    .setFooter({ text: "Nilou pixel art by WrioDrocher415 · Nilou © HoYoverse" });
  return interaction.reply({ embeds: [embed], ephemeral: true });
}

export { BUTTON_PREFIX };
