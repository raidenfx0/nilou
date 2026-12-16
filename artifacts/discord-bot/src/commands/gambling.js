import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { FOOTER_MAIN, DIVIDER } from "../theme.js";
import { getEmojiString } from "../utils/emojiCache.js";
import {
  withTx, getAccount, applyDelta, claimKeyCooldown, releaseKeyCooldown, peekKeyCooldown, lockKeyUntil, ledgerSum,
} from "../economy/core.js";

const E = (name, fallback) => getEmojiString(name) || fallback;

// ─── Guards ───────────────────────────────────────────────────────────────────
// One cooldown shared by every game, one open bet at a time, a cap on how much of your balance a
// single bet can be, a cap on what you can lose in 24 hours, and a self-exclusion lock.
export const GAMBLE_COOLDOWN_MS = 20 * 1000;
export const MAX_BET_SHARE = 0.5;                          // of your balance
export const DAILY_LOSS_CAP = { coins: 25_000, theater_credits: 2_500 };
const LOCK_KEY = "gamble_lock";
const openBets = new Set();                                // userIds with a bet being resolved

// Payouts are TOTAL returned for a winning bet. Targets: flip 95%, roulette red/black ~97%, slots ~86%.
export const FLIP_PAYOUT = 1.9;
export const ROULETTE_PAYOUT = { red: 2, black: 2, green: 36 };

const SLOTS_SYMBOLS = ["🌸","💎","⭐","🎭","🌙","🎟️","🌊","🏆"];
const CURRENCY_LABEL = { coins: "💠 coins", theater_credits: "🎟️ Theater Credits" };
const dayAgo = () => Date.now() - 86_400_000;

export const data = new SlashCommandBuilder()
  .setName("gamble")
  .setDescription("Theater Gambling Hall 🎲")
  .addSubcommand(sub =>
    sub.setName("bet").setDescription("Bet your coins on a coin flip")
      .addIntegerOption(o => o.setName("amount").setDescription("Amount to bet (💠 coins)").setRequired(true).setMinValue(10))
      .addStringOption(o => o.setName("side").setDescription("Heads or tails?").setRequired(true)
        .addChoices({ name: "🌸 Heads", value: "heads" }, { name: "💧 Tails", value: "tails" }))
  )
  .addSubcommand(sub =>
    sub.setName("slots").setDescription("Spin the Theater slot machine!")
      .addIntegerOption(o => o.setName("amount").setDescription("Amount to bet (💠 coins)").setRequired(true).setMinValue(10))
  )
  .addSubcommand(sub =>
    sub.setName("roulette").setDescription("Place a roulette bet")
      .addIntegerOption(o => o.setName("amount").setDescription("Amount to bet (💠 coins)").setRequired(true).setMinValue(10))
      .addStringOption(o => o.setName("bet_type").setDescription("Your bet").setRequired(true)
        .addChoices(
          { name: "🔴 Red (2×)",   value: "red"   },
          { name: "⚫ Black (2×)", value: "black" },
          { name: "🟢 Green (36×)",value: "green" },
        ))
  )
  .addSubcommand(sub =>
    sub.setName("credits").setDescription("Bet Theater Credits instead of coins")
      .addIntegerOption(o => o.setName("amount").setDescription("🎟️ Theater Credits to bet").setRequired(true).setMinValue(5))
      .addStringOption(o => o.setName("side").setDescription("Heads or tails?").setRequired(true)
        .addChoices({ name: "🌸 Heads", value: "heads" }, { name: "💧 Tails", value: "tails" }))
  )
  .addSubcommand(sub =>
    sub.setName("lock").setDescription("Lock yourself out of gambling for a while (can't be undone early)")
      .addIntegerOption(o => o.setName("days").setDescription("How many days (1-30)").setRequired(true).setMinValue(1).setMaxValue(30))
  );

/** Pure game logic, exported so it can be tested without Discord. Returns the TOTAL paid back (0 = lost). */
export function playFlip(amount, side, rng = Math.random) {
  const result = rng() < 0.5 ? "heads" : "tails";
  return { result, payout: result === side ? Math.floor(amount * FLIP_PAYOUT) : 0 };
}
export function playSlots(amount, rng = Math.random) {
  const reels = [0, 1, 2].map(() => SLOTS_SYMBOLS[Math.floor(rng() * SLOTS_SYMBOLS.length)]);
  const [a, b, c] = reels;
  let mult = 0;
  if (a === b && b === c) mult = a === "🏆" ? 50 : a === "💎" ? 20 : a === "🎟️" ? 10 : 5;
  else if (a === b || b === c || a === c) mult = 2;
  return { reels, mult, payout: amount * mult };
}
const RED = [1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36];
export function playRoulette(amount, betType, rng = Math.random) {
  const number = Math.floor(rng() * 37);
  const color = number === 0 ? "green" : RED.includes(number) ? "red" : "black";
  const won = betType === color;
  const mult = ROULETTE_PAYOUT[betType];
  return { number, color, won, mult, payout: won ? amount * mult : 0 };
}

export async function execute(interaction) {
  const sub    = interaction.options.getSubcommand();
  const userId = interaction.user.id;

  // ── Self-exclusion ───────────────────────────────────────────────────────────
  if (sub === "lock") {
    const days = interaction.options.getInteger("days");
    await lockKeyUntil(userId, LOCK_KEY, Date.now() + days * 86_400_000);
    return interaction.reply({
      content: `🔒 You're locked out of gambling for **${days} day${days === 1 ? "" : "s"}**. It can't be lifted early. Take care of yourself! 🌸`,
      ephemeral: true,
    });
  }

  const locked = await peekKeyCooldown(userId, LOCK_KEY);
  if (locked > 0) {
    return interaction.reply({ content: `🔒 You locked yourself out of gambling. It ends <t:${Math.ceil((Date.now() + locked) / 1000)}:R>.`, ephemeral: true });
  }
  if (openBets.has(userId)) {
    return interaction.reply({ content: "🎲 Your last bet is still being settled. One at a time!", ephemeral: true });
  }
  const cd = await claimKeyCooldown(userId, "gamble", GAMBLE_COOLDOWN_MS);
  if (!cd.ok) {
    return interaction.reply({ content: `⏳ Cooldown! Wait **${Math.ceil(cd.remainingMs / 1000)}s** before gambling again.`, ephemeral: true });
  }

  openBets.add(userId);
  try {
    await interaction.deferReply();
    const amount   = interaction.options.getInteger("amount");
    const currency = sub === "credits" ? "theater_credits" : "coins";

    // Refusals give the cooldown back: a bet that never happened shouldn't cost you the wait.
    const refuse = async (content) => { await releaseKeyCooldown(userId, "gamble"); return interaction.editReply({ content }); };

    const eco = await getAccount(userId);
    const balance = eco[currency];
    if (balance < amount) return refuse(`❌ Not enough ${CURRENCY_LABEL[currency]}!`);

    const maxBet = Math.floor(balance * MAX_BET_SHARE);
    if (amount > maxBet) {
      return refuse(`🎲 You can bet at most **${Math.round(MAX_BET_SHARE * 100)}%** of your balance at once: **${maxBet.toLocaleString()}** ${CURRENCY_LABEL[currency]} right now.`);
    }
    const lostToday = -(await ledgerSum(userId, { currency, reasonPrefix: "gamble_", sinceMs: dayAgo() }));
    if (lostToday + amount > DAILY_LOSS_CAP[currency]) {
      return refuse(`🛑 Daily loss limit: you've lost **${Math.max(0, lostToday).toLocaleString()}** of **${DAILY_LOSS_CAP[currency].toLocaleString()}** ${CURRENCY_LABEL[currency]} in the last 24h. Take a break! 🌸`);
    }

    // Decide the game, then take the bet and pay out in ONE transaction.
    let play, view;
    if (sub === "bet" || sub === "credits") {
      const side = interaction.options.getString("side");
      play = playFlip(amount, side);
      view = (won) => ({
        title: won ? `✦ You Won! ${E("NilouCheer", "🎉")}` : `✦ You Lost ${E("NilouDespair", "💧")}`,
        color: won ? 0x2ecc71 : 0xe74c3c,
        body: `The coin landed on **${play.result === "heads" ? "🌸 Heads" : "💧 Tails"}**!`,
      });
    } else if (sub === "slots") {
      play = playSlots(amount);
      const [a, b, c] = play.reels;
      view = (won) => ({
        title: won ? `✦ JACKPOT! ${play.mult}× ${E("NilouDerpGun2", "🎰")}` : `✦ No Match ${E("NilouDespair", "💧")}`,
        color: won ? 0xf1c40f : 0xe74c3c,
        body: `[ ${a} | ${b} | ${c} ]`,
        note: won ? ` (${play.mult}× multiplier!)` : "",
      });
    } else {
      play = playRoulette(amount, interaction.options.getString("bet_type"));
      const ball = play.color === "green" ? "🟢" : play.color === "red" ? "🔴" : "⚫";
      view = (won) => ({
        title: won ? `✦ Roulette Win! ${E("NilouCheer", "🎡")}` : `✦ Roulette Loss ${E("NilouDespair", "💧")}`,
        color: won ? 0x2ecc71 : 0xe74c3c,
        body: `Ball landed on **${ball} ${play.number}**!`,
        note: won ? ` (${play.mult}× payout)` : "",
      });
    }

    const settled = await withTx(async (db) => {
      const bet = await applyDelta(userId, { [currency]: -amount }, { reason: "gamble_bet", source: sub, db });
      if (!bet) return null;                                      // spent it elsewhere in the meantime
      if (play.payout <= 0) return bet.account;
      return (await applyDelta(userId, { [currency]: play.payout }, { reason: "gamble_win", source: sub, meta: { bet: amount }, db })).account;
    });
    if (!settled) return refuse(`❌ Not enough ${CURRENCY_LABEL[currency]}!`);

    const won  = play.payout > 0;
    const gain = play.payout - amount;
    const v    = view(won);
    const symbol = currency === "theater_credits" ? "🎟️" : E("NilouRich", "💠");
    const embed = new EmbedBuilder().setColor(v.color)
      .setTitle(v.title)
      .setDescription(
        `${DIVIDER}\n` +
        `${v.body}\n\n` +
        `${won ? `+${gain.toLocaleString()}` : `-${amount.toLocaleString()}`} ${symbol}${v.note || ""}\n` +
        `New balance: **${settled[currency].toLocaleString()}**\n` +
        `${DIVIDER}`
      )
      .setFooter(FOOTER_MAIN).setTimestamp();
    return interaction.editReply({ embeds: [embed] });
  } finally {
    openBets.delete(userId);
  }
}
