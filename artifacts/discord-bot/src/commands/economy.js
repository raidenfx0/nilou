import { SlashCommandBuilder, EmbedBuilder, AttachmentBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import { NILOU_RED, FOOTER_MAIN, DIVIDER } from "../theme.js";
import { createLevelCard } from "../utils/levelCard.js";
import { getEmojiString } from "../utils/emojiCache.js";
import {
  withTx, getAccount, applyDelta, spend, transfer, claimCooldown, claimDaily, addItem, removeItem,
  getInventory, getEquipment, getActiveBuffs, consumeCharge, activateBuff, ledgerSum,
} from "../economy/core.js";
import { progressFor, progressBar } from "../economy/progress.js";
import { SHOP_ITEMS, SHOP_CATEGORIES, SLOT_LABEL, RARITY, getItem, itemLabel, buffMultipliers } from "../economy/items.js";
import { board } from "../economy/boards.js";
import { renderShelf } from "../economy/battle/card.js";

// ─── Constants ────────────────────────────────────────────────────────────────
const PERFORM_CD  = 30 * 60 * 1000;
const WORK_CD     = 4  * 60 * 60 * 1000;
const DAILY_CD    = 24 * 60 * 60 * 1000;
const DAILY_GRACE = 48 * 60 * 60 * 1000;

const DAILY_BASE_COINS = 200;
const DAILY_BASE_TC    = 20;

// Anti-abuse for transfers: a tax, a minimum level and account age, and a daily cap that grows with level.
const TRANSFER_TAX = 0.05;
const TRANSFER_MIN_LEVEL = 5;
const TRANSFER_MIN_ACCOUNT_DAYS = 7;
const transferDailyCap = (level) => 2000 + level * 500;

function rand(min, max)  { return Math.floor(Math.random() * (max - min + 1)) + min; }
const E = (name, fallback) => getEmojiString(name) || fallback;
function fmt(n) { return Number(n).toLocaleString(); }
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// ─── Builder ──────────────────────────────────────────────────────────────────
export const data = new SlashCommandBuilder()
  .setName("economy")
  .setDescription("Zubayr Theater Economy")
  .addSubcommand(s => s.setName("balance").setDescription("Check your coins and Theater Credits"))
  .addSubcommand(s => s.setName("daily").setDescription("Claim your daily Theater reward (streaks give bonuses!)"))
  .addSubcommand(s =>
    s.setName("perform").setDescription("Perform on stage — earn coins, credits, and fame! (30m cooldown)")
  )
  .addSubcommand(s => s.setName("work").setDescription("Do a quick shift at the theater (4h cooldown)"))
  .addSubcommand(s =>
    s.setName("profile").setDescription("View your full theater profile")
      .addUserOption(o => o.setName("user").setDescription("View another user's profile").setRequired(false))
  )
  .addSubcommand(s =>
    s.setName("shop").setDescription("Browse Menakeri's Treasure Shop")
      .addStringOption(o => o.setName("shelf").setDescription("Which shelf to browse")
        .addChoices({ name: "🧪 Consumables", value: "consumables" }, { name: "👗 Gear", value: "gear" }))
  )
  .addSubcommand(s =>
    s.setName("buy").setDescription("Buy an item from the shop")
      .addStringOption(o => o.setName("item").setDescription("Item to buy").setRequired(true).setAutocomplete(true))
      .addStringOption(o => o.setName("currency").setDescription("Pay with coins or Theater Credits")
        .addChoices({ name: "💠 Coins", value: "coins" }, { name: "🎟️ Theater Credits", value: "theater_credits" }))
  )
  .addSubcommand(s =>
    s.setName("use").setDescription("Use a consumable from your inventory")
      .addStringOption(o => o.setName("item").setDescription("Consumable to use").setRequired(true).setAutocomplete(true))
  )
  .addSubcommand(s =>
    s.setName("inventory").setDescription("View your inventory")
      .addUserOption(o => o.setName("user").setDescription("View another user's inventory").setRequired(false))
  )
  .addSubcommand(s =>
    s.setName("transfer").setDescription("Send coins to another user (5% tax)")
      .addUserOption(o => o.setName("user").setDescription("Who to send coins to").setRequired(true))
      .addIntegerOption(o => o.setName("amount").setDescription("Amount of coins to send").setRequired(true).setMinValue(1))
  )
  .addSubcommand(s =>
    s.setName("leaderboard").setDescription("Top performers: this server or everyone")
      .addStringOption(o => o.setName("type").setDescription("Sort by")
        .addChoices(
          { name: "💠 Coins",           value: "coins"           },
          { name: "🎟️ Theater Credits", value: "theater_credits" },
          { name: "🎭 Fame",            value: "fame"            },
          { name: "⭐ EXP",             value: "exp"             },
        ))
      .addStringOption(o => o.setName("scope").setDescription("Who to rank")
        .addChoices({ name: "This server", value: "server" }, { name: "Everyone (global)", value: "global" }))
      .addStringOption(o => o.setName("period").setDescription("All time, or what was earned this week")
        .addChoices({ name: "All time", value: "all" }, { name: "This week (earned)", value: "weekly" }))
  );

// ─── Autocomplete (item names) ────────────────────────────────────────────────
export async function autocomplete(interaction) {
  const focused = interaction.options.getFocused(true);
  if (focused.name !== "item") return interaction.respond([]);
  const sub = interaction.options.getSubcommand();
  const typed = String(focused.value || "").toLowerCase();

  let pool = SHOP_ITEMS;
  if (sub === "use") {
    const inv = await getInventory(interaction.user.id);
    pool = Object.keys(inv).map(getItem).filter((i) => i?.type === "consumable");
  }
  const matches = pool
    .filter((i) => i.name.toLowerCase().includes(typed) || i.id.includes(typed))
    .slice(0, 25)
    .map((i) => ({ name: `${i.emoji} ${i.name}`.slice(0, 100), value: i.id }));
  return interaction.respond(matches);
}

const levelUpCard = async (interaction, level, rank, rewardLines) => {
  try {
    const buf = await createLevelCard({
      username: interaction.user.username,
      avatarUrl: interaction.user.displayAvatarURL({ extension: "png", size: 256 }),
      level, rewardLines,
    });
    return new AttachmentBuilder(buf, { name: "levelup.png" });
  } catch { return null; }
};

// ─── Execute ──────────────────────────────────────────────────────────────────
export async function execute(interaction) {
  const sub     = interaction.options.getSubcommand();
  const userId  = interaction.user.id;

  // ── Balance ─────────────────────────────────────────────────────────────────
  if (sub === "balance") {
    const eco = await getAccount(userId);
    const p   = progressFor(eco.exp);

    const embed = new EmbedBuilder().setColor(NILOU_RED)
      .setTitle(`✦ ${interaction.user.username}'s Balance`)
      .setThumbnail(interaction.user.displayAvatarURL({ dynamic: true }))
      .setDescription(
        `${DIVIDER}\n` +
        `${E("coins", "💠")} Coins: **${fmt(eco.coins)}**\n` +
        `${E("theatercredits", "🎟️")} Theater Credits: **${fmt(eco.theater_credits)}**\n` +
        `${E("fame", "🎭")} Fame: **${fmt(eco.fame)}**\n` +
        `${DIVIDER}`
      )
      .addFields(
        { name: `${E("exp", "⭐")} Level`, value: `**${p.level}** — ${p.rank}`, inline: true },
        { name: "📈 EXP Progress", value: `${fmt(eco.exp)} / ${fmt(p.nextLevelAt)}\n${progressBar(p.pct)} ${p.pct}%`, inline: false },
        { name: `${E("NilouBlush", "🔥")} Daily Streak`, value: `**${eco.daily_streak || 0}** days`, inline: true },
      )
      .setFooter(FOOTER_MAIN).setTimestamp();
    return interaction.reply({ embeds: [embed] });
  }

  // ── Daily ────────────────────────────────────────────────────────────────────
  if (sub === "daily") {
    const now = Date.now();
    const res = await withTx(async (db) => {
      const claim = await claimDaily(userId, { now, cooldownMs: DAILY_CD, graceMs: DAILY_GRACE, db });
      if (!claim.ok) return { cooldown: claim.remainingMs };

      const buffs = buffMultipliers(await getActiveBuffs(userId, { now, db }));
      const streak      = claim.streak;
      const streakBonus = Math.min(streak * 0.05, 1.5); // max +150%
      const coinsEarned = Math.round((DAILY_BASE_COINS + rand(50, 150)) * (1 + streakBonus));
      const tcEarned    = Math.round((DAILY_BASE_TC + rand(5, 30)) * (1 + streakBonus * 0.5));
      const expEarned   = Math.round(rand(10, 30) * buffs.exp);

      const r = await applyDelta(userId, { coins: coinsEarned, theater_credits: tcEarned, exp: expEarned },
        { reason: "daily", source: "economy", meta: { streak }, db });
      return { r, streak, streakBonus, coinsEarned, tcEarned, expEarned };
    });

    if (res.cooldown !== undefined) {
      const h = Math.floor(res.cooldown / 3600000);
      const m = Math.floor((res.cooldown % 3600000) / 60000);
      return interaction.reply({ content: `⏳ Your daily reward resets in **${h}h ${m}m**. Come back then!`, ephemeral: true });
    }

    const { r, streak, streakBonus, coinsEarned, tcEarned, expEarned } = res;
    const milestones = { 7: "🎁 **7-day bonus!**", 30: "💎 **30-day legend!**", 100: "👑 **100-day crown!**" };
    const milestone  = milestones[streak] || "";

    const embed = new EmbedBuilder().setColor(NILOU_RED)
      .setTitle(`✦ Daily Theater Reward ${E("NilouDance", "🌸")}`)
      .setThumbnail(interaction.user.displayAvatarURL({ dynamic: true }))
      .setDescription(
        `${DIVIDER}\n` +
        `**${interaction.user.username}** collected their daily reward!\n\n` +
        `${E("coins", "💠")} **+${fmt(coinsEarned)}** Coins\n` +
        `${E("theatercredits", "🎟️")} **+${tcEarned}** Theater Credits\n` +
        `${E("exp", "⭐")} **+${expEarned}** EXP\n` +
        (streakBonus > 0 ? `\n${E("NilouCheer", "✨")} **Streak Bonus:** +${Math.round(streakBonus * 100)}%\n` : "") +
        (milestone ? `\n${milestone}\n` : "") +
        `${DIVIDER}`
      )
      .addFields(
        { name: `${E("NilouBlush", "🔥")} Streak`, value: `**${streak}** day${streak !== 1 ? "s" : ""}`, inline: true },
        { name: `${E("coins", "💰")} New Balance`, value: `**${fmt(r.account.coins)}**`, inline: true },
      )
      .setFooter(FOOTER_MAIN).setTimestamp();

    if (r.levelUp) {
      const file = await levelUpCard(interaction, r.levelUp.to, r.levelUp.rank,
        [`💠 +${fmt(coinsEarned)} Coins · 🎟️ +${tcEarned} TC`, `🔥 ${streak}-day streak · ${r.levelUp.rank}`]);
      if (file) { embed.setImage("attachment://levelup.png"); return interaction.reply({ embeds: [embed], files: [file] }); }
    }
    return interaction.reply({ embeds: [embed] });
  }

  // ── Perform ──────────────────────────────────────────────────────────────────
  if (sub === "perform") {
    await interaction.deferReply();
    const now = Date.now();

    const res = await withTx(async (db) => {
      const cd = await claimCooldown(userId, "last_perform", PERFORM_CD, { now, db });
      if (!cd.ok) return { cooldown: cd.remainingMs };

      const buffs = await getActiveBuffs(userId, { now, db });
      const m = buffMultipliers(buffs);
      // An activated Grace Blessing is used first; an unused one in the inventory still works
      // automatically, exactly as it did before /economy use existed.
      let grace = false;
      if (m.grace && await consumeCharge(userId, "grace", { now, db })) grace = true;
      else if (await removeItem(userId, "grace_blessing", 1, db)) grace = true;
      const mult = grace ? 2 : 1;

      const coins = rand(80, 300) * mult;
      const tc    = rand(8, 40)   * mult;
      const fame  = Math.round(rand(15, 60) * mult * m.fame);
      const exp   = Math.round(rand(30, 80) * m.exp);

      const r = await applyDelta(userId, { coins, theater_credits: tc, fame, exp },
        { reason: "perform", source: "economy", meta: { grace }, db });
      return { r, coins, tc, fame, exp, grace, m };
    });

    if (res.cooldown !== undefined) {
      const remaining = Math.ceil(res.cooldown / 60000);
      return interaction.editReply({ content: `🌸 Rest before performing again! Come back in **${remaining} min**.` });
    }

    const { r, coins, tc, fame, exp, grace, m } = res;
    const PERFORMANCES = [
      "danced the Nilou special at the Grand Stage",
      "performed a breathtaking water ballet",
      "led the opening act at the Zubayr Theater",
      "enchanted the crowd with a solo dance",
      "brought tears to every eye with an emotional performance",
      "twirled through a Padisarah storm on the main stage",
      "wowed the Grand Bazaar crowd with an impromptu show",
    ];
    const level = r.account.level, rank = r.account.rank;

    const embed = new EmbedBuilder().setColor(NILOU_RED)
      .setTitle(`✦ Performance Complete! ${E("NilouDance", "🎭")}`)
      .setDescription(
        `${DIVIDER}\n` +
        `${E("NilouDance", "🌸")} ${interaction.user} ${pick(PERFORMANCES)}!\n\n` +
        `${E("coins", "💠")} **+${fmt(coins)}** Coins${grace ? " *(×2 Grace!)*" : ""}\n` +
        `${E("theatercredits", "🎟️")} **+${tc}** Theater Credits\n` +
        `${E("fame", "🎭")} **+${fame}** Fame${m.fame > 1 ? " *(Curtain Call!)*" : ""}\n` +
        `${E("exp", "⭐")} **+${exp}** EXP${m.exp > 1 ? " *(Moonlit!)*" : ""}\n\n` +
        `Balance: **${fmt(r.account.coins)}** · Level **${level}** ${rank}` +
        `\n${DIVIDER}`
      )
      .setFooter(FOOTER_MAIN).setTimestamp();

    if (r.levelUp) {
      const file = await levelUpCard(interaction, r.levelUp.to, rank,
        [`${E("coins", "💠")} +${fmt(coins)} · ${E("theatercredits", "🎟️")} +${tc} · ${E("fame", "🎭")} +${fame}`, `Rank: ${rank}`]);
      if (file) { embed.setImage("attachment://levelup.png"); return interaction.editReply({ embeds: [embed], files: [file] }); }
    }
    return interaction.editReply({ embeds: [embed] });
  }

  // ── Work ─────────────────────────────────────────────────────────────────────
  if (sub === "work") {
    await interaction.deferReply();
    const now = Date.now();

    const res = await withTx(async (db) => {
      const cd = await claimCooldown(userId, "last_work", WORK_CD, { now, db });
      if (!cd.ok) return { cooldown: cd.remainingMs };
      const m = buffMultipliers(await getActiveBuffs(userId, { now, db }));
      const coins = rand(30, 100);
      const exp   = Math.round(rand(5, 20) * m.exp);
      const r = await applyDelta(userId, { coins, exp }, { reason: "work", source: "economy", db });
      return { r, coins, exp, m };
    });

    if (res.cooldown !== undefined) {
      const remaining = Math.ceil(res.cooldown / 3600000 * 10) / 10;
      return interaction.editReply({ content: `⏳ You need to rest after your shift! Back in **${remaining}h**.` });
    }

    const JOBS = [
      "Set up stage props before the show",
      "Handled ticket sales at the Zubayr Theater entrance",
      "Helped the costume department backstage",
      "Delivered refreshments to performers",
      "Swept the Grand Bazaar stage after the evening show",
      "Assisted the lighting crew during rehearsal",
    ];
    const { r, coins, exp, m } = res;
    const embed = new EmbedBuilder().setColor(0x4a90d9)
      .setTitle(`✦ Work Shift Complete! ${E("NilouGoToBed", "💤")}`)
      .setDescription(
        `${DIVIDER}\n${E("NilouWorried", "📋")} **${pick(JOBS)}**\n\n` +
        `${E("coins", "💠")} **+${coins}** Coins\n` +
        `${E("exp", "⭐")} **+${exp}** EXP${m.exp > 1 ? " *(Moonlit!)*" : ""}\n\n` +
        `Balance: **${fmt(r.account.coins)}**\n${DIVIDER}`
      )
      .setFooter(FOOTER_MAIN).setTimestamp();
    return interaction.editReply({ embeds: [embed] });
  }

  // ── Profile ──────────────────────────────────────────────────────────────────
  if (sub === "profile") {
    const target = interaction.options.getUser("user") || interaction.user;
    await interaction.deferReply();
    const [eco, inv, equipment] = await Promise.all([getAccount(target.id), getInventory(target.id), getEquipment(target.id)]);
    const p = progressFor(eco.exp);
    const invLines = Object.entries(inv).map(([id, qty]) => `${getItem(id)?.name || id}${qty > 1 ? ` ×${qty}` : ""}`);
    const worn = Object.entries(equipment).map(([slot, id]) => getItem(id) && `${getItem(id).emoji} ${getItem(id).name}`).filter(Boolean);

    const embed = new EmbedBuilder().setColor(NILOU_RED)
      .setTitle(`✦ ${target.username}'s Theater Profile`)
      .setThumbnail(target.displayAvatarURL({ dynamic: true }))
      .setDescription(`${DIVIDER}\n${E("NilouDance", "🎭")} **${p.rank}** · Level **${p.level}**\n${DIVIDER}`)
      .addFields(
        { name: `${E("coins", "💠")} Coins`,            value: fmt(eco.coins),            inline: true },
        { name: `${E("theatercredits", "🎟️")} Theater Credits`, value: fmt(eco.theater_credits),   inline: true },
        { name: `${E("fame", "🎭")} Fame`,             value: fmt(eco.fame),              inline: true },
        { name: `${E("exp", "⭐")} EXP`,              value: `${fmt(eco.exp)} / ${fmt(p.nextLevelAt)}\n${progressBar(p.pct)} ${p.pct}%`, inline: false },
        { name: `${E("NilouBlush", "🔥")} Daily Streak`,     value: `**${eco.daily_streak || 0}** days`, inline: true },
        { name: "👗 Wearing", value: worn.length ? worn.join("\n") : "*Nothing yet. Try `/loadout`.*", inline: true },
        { name: "🎒 Inventory", value: invLines.length ? invLines.slice(0, 5).join("\n") + (invLines.length > 5 ? `\n*(+${invLines.length - 5} more)*` : "") : "*Empty*", inline: false },
      )
      .setFooter(FOOTER_MAIN).setTimestamp();
    return interaction.editReply({ embeds: [embed] });
  }

  // ── Shop ─────────────────────────────────────────────────────────────────────
  if (sub === "shop") {
    await interaction.deferReply();
    const shelf = interaction.options.getString("shelf") || "consumables";
    const items = SHOP_CATEGORIES[shelf];
    const embed = new EmbedBuilder().setColor(NILOU_RED)
      .setTitle(`✦ Menakeri's Treasure Shop ${E("NilouDespair", "🛍️")}`)
      .setDescription(`${E("NilouBlush", "🌸")} Use \`/economy buy <item>\` to purchase, \`/economy shop shelf:Gear\` for outfits and props!`)
      .setFooter(FOOTER_MAIN).setTimestamp();

    let file = null;
    try { file = new AttachmentBuilder(await renderShelf(items, shelf === "gear" ? "MENAKERI'S TREASURE SHOP · GEAR" : "MENAKERI'S TREASURE SHOP"), { name: "shelf.png", description: "Items for sale with their prices" }); } catch { /* text fallback below */ }

    if (file) {
      embed.setImage("attachment://shelf.png");
      embed.addFields(items.map(item => ({
        name:  `${item.emoji} ${item.name}`,
        value: `${item.desc}${item.perk ? `\n*${item.perk.name}: ${item.perk.text}*` : ""}\n-# ID: ${item.id}`,
        inline: true,
      })));
    } else {
      embed.addFields(items.map(item => ({
        name:  `${item.emoji} ${item.name}${item.type === "gear" ? ` · ${RARITY[item.rarity].name} ${SLOT_LABEL[item.slot]}` : ""}`,
        value: `${E("coins", "💠")} ${fmt(item.price)} Coins / ${E("theatercredits", "🎟️")} ${fmt(item.tcPrice)} TC · ID: \`${item.id}\`\n${item.desc}${item.type === "consumable" ? " *(consumable)*" : ""}`,
        inline: false,
      })));
    }
    return interaction.editReply({ embeds: [embed], files: file ? [file] : [] });
  }

  // ── Buy ──────────────────────────────────────────────────────────────────────
  if (sub === "buy") {
    const itemId   = interaction.options.getString("item");
    const currency = interaction.options.getString("currency") || "coins";
    const item     = SHOP_ITEMS.find(i => i.id === itemId);
    if (!item) return interaction.reply({ content: "❌ Item not found.", ephemeral: true });

    await interaction.deferReply({ ephemeral: true });
    const price = currency === "theater_credits" ? item.tcPrice : item.price;
    const sign  = currency === "theater_credits" ? "🎟️" : "💠";

    const res = await withTx(async (db) => {
      // Gear is one-of-a-kind: a second copy would do nothing, so don't take the money for it.
      if (item.type === "gear" && (await getInventory(userId, db))[item.id]) return { owned: true };
      const paid = await spend(userId, currency, price, { reason: "shop_buy", source: "shop", meta: { item: item.id }, db });
      if (!paid) return { short: true };
      await addItem(userId, item.id, 1, db);
      return { paid };
    });

    if (res.owned) return interaction.editReply({ content: `🌸 You already own **${item.name}**. Wear it with \`/loadout\`.` });
    if (res.short) {
      const have = (await getAccount(userId))[currency];
      return interaction.editReply({ content: `❌ Need ${fmt(price)} ${sign} — you only have ${fmt(have)}.` });
    }
    const hint = item.type === "gear" ? " Wear it with `/loadout`." : " Activate it with `/economy use`.";
    return interaction.editReply({ content: `🌸 You bought **${item.name}**! ${item.desc}${hint}` });
  }

  // ── Use ──────────────────────────────────────────────────────────────────────
  if (sub === "use") {
    const item = getItem(interaction.options.getString("item"));
    if (!item) return interaction.reply({ content: "❌ Item not found.", ephemeral: true });
    if (item.type !== "consumable") {
      return interaction.reply({ content: `🌸 **${item.name}** is gear. Wear it with \`/loadout\`.`, ephemeral: true });
    }
    await interaction.deferReply({ ephemeral: true });

    const used = await withTx(async (db) => {
      if (!(await removeItem(userId, item.id, 1, db))) return false;
      await activateBuff(userId, item.use.buff, { durationMs: item.use.durationMs ?? null, charges: item.use.charges ?? null }, db);
      return true;
    });
    if (!used) return interaction.editReply({ content: `❌ You don't have a **${item.name}**. Buy one with \`/economy buy\`.` });
    return interaction.editReply({ content: `${item.emoji} **${item.name}** is active! ${item.desc}` });
  }

  // ── Inventory ────────────────────────────────────────────────────────────────
  if (sub === "inventory") {
    const target = interaction.options.getUser("user") || interaction.user;
    const [inv, equipment] = await Promise.all([getInventory(target.id), getEquipment(target.id)]);
    const worn = new Set(Object.values(equipment));
    const entries = Object.entries(inv);

    const embed = new EmbedBuilder().setColor(NILOU_RED)
      .setTitle(`✦ ${target.username}'s Inventory`)
      .setDescription(
        entries.length === 0
          ? `${DIVIDER}\n🌸 No items yet! Visit \`/economy shop\`.\n${DIVIDER}`
          : `${DIVIDER}\n${entries.map(([id, qty]) => {
              const it = getItem(id);
              if (!it) return `Unknown: ${id}${qty > 1 ? ` ×${qty}` : ""}`;
              return `${itemLabel(it)}${qty > 1 ? ` ×${qty}` : ""}${worn.has(id) ? " ✅" : ""} — ${it.desc}`;
            }).join("\n")}\n${DIVIDER}`
      )
      .setFooter(FOOTER_MAIN).setTimestamp();
    return interaction.reply({ embeds: [embed] });
  }

  // ── Transfer ─────────────────────────────────────────────────────────────────
  if (sub === "transfer") {
    const target = interaction.options.getUser("user");
    const amount = interaction.options.getInteger("amount");

    if (target.id === userId) return interaction.reply({ content: "❌ You can't send coins to yourself.", ephemeral: true });
    if (target.bot)           return interaction.reply({ content: "❌ You can't send coins to a bot.", ephemeral: true });

    await interaction.deferReply();
    const eco = await getAccount(userId);
    const ageDays = (Date.now() - interaction.user.createdTimestamp) / 86_400_000;
    if (eco.level < TRANSFER_MIN_LEVEL) {
      return interaction.editReply({ content: `🌸 You need to reach **level ${TRANSFER_MIN_LEVEL}** before you can send coins.` });
    }
    if (ageDays < TRANSFER_MIN_ACCOUNT_DAYS) {
      return interaction.editReply({ content: `🌸 Discord accounts under **${TRANSFER_MIN_ACCOUNT_DAYS} days** old can't send coins yet.` });
    }
    const cap  = transferDailyCap(eco.level);
    const sent = -(await ledgerSum(userId, { reasonPrefix: "transfer_out", sinceMs: Date.now() - 86_400_000, sign: -1 }));
    if (sent + amount > cap) {
      return interaction.editReply({ content: `🌸 Your daily sending limit is **${fmt(cap)}** 💠 (you've sent ${fmt(sent)}). It grows as you level up.` });
    }

    const result = await transfer(userId, target.id, amount, { taxRate: TRANSFER_TAX, reason: "transfer" });
    if (!result) return interaction.editReply({ content: `❌ You only have **${fmt(eco.coins)}** 💠.` });

    const embed = new EmbedBuilder().setColor(NILOU_RED)
      .setTitle("✦ Coins Transferred 💠")
      .setDescription(
        `${DIVIDER}\n` +
        `💠 **${fmt(result.received)}** coins sent to ${target}!\n` +
        `-# ${fmt(result.sent)} sent · ${fmt(result.tax)} (${Math.round(TRANSFER_TAX * 100)}%) tax\n\n` +
        `Your balance: **${fmt(eco.coins - result.sent)}** 💠\n` +
        `${DIVIDER}`
      )
      .setFooter(FOOTER_MAIN).setTimestamp();
    return interaction.editReply({ embeds: [embed] });
  }

  // ── Leaderboard ──────────────────────────────────────────────────────────────
  if (sub === "leaderboard") {
    const type   = interaction.options.getString("type")   || "coins";
    const scope  = interaction.options.getString("scope")  || "server";
    const period = interaction.options.getString("period") || "all";
    await interaction.deferReply();

    let userIds = null;
    let partial = false;
    if (scope === "server") {
      if (!interaction.guild) return interaction.editReply({ content: "🌸 Server boards only work in a server. Try `scope: Everyone`." });
      const { guild } = interaction;
      if (guild.members.cache.size < guild.memberCount * 0.9 && guild.memberCount <= 10_000) {
        await guild.members.fetch().catch(() => {});
      }
      userIds = [...guild.members.cache.keys()];
      partial = guild.members.cache.size < guild.memberCount * 0.9;
    }
    const rows = await board(type, { userIds, weekly: period === "weekly", limit: 100 });

    const label = { coins: `${E("coins", "💠")} Coins`, theater_credits: `${E("theatercredits", "🎟️")} Theater Credits`, fame: `${E("fame", "🎭")} Fame`, exp: `${E("exp", "⭐")} EXP` }[type];
    const medals = ["🥇", "🥈", "🥉"];
    const PAGE = 10;
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    let page = 0;

    const render = () => {
      const slice = rows.slice(page * PAGE, page * PAGE + PAGE);
      return new EmbedBuilder().setColor(NILOU_RED)
        .setTitle(`✦ ${scope === "server" ? interaction.guild.name : "Global"} Leaderboard — ${label}${period === "weekly" ? " · this week" : ""}`)
        .setDescription(
          rows.length === 0
            ? "No data yet — start performing!"
            : slice.map((r, i) => {
                const n = page * PAGE + i;
                return `${medals[n] || `**${n + 1}.**`} <@${r.userId}> — **${fmt(r.value)}** ${label.split(" ")[0]}`;
              }).join("\n")
        )
        .setFooter({ text: `${FOOTER_MAIN.text}${pages > 1 ? ` · Page ${page + 1}/${pages}` : ""}${partial ? " · some members not cached" : ""}` })
        .setTimestamp();
    };
    const buttons = (disabled = false) => new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("lb_prev").setEmoji("◀️").setStyle(ButtonStyle.Secondary).setDisabled(disabled || page === 0),
      new ButtonBuilder().setCustomId("lb_next").setEmoji("▶️").setStyle(ButtonStyle.Secondary).setDisabled(disabled || page >= pages - 1),
    );

    const msg = await interaction.editReply({ embeds: [render()], components: pages > 1 ? [buttons()] : [], allowedMentions: { parse: [] } });
    if (pages <= 1) return msg;

    const collector = msg.createMessageComponentCollector({ time: 60_000, filter: (i) => i.user.id === userId });
    collector.on("collect", async (i) => {
      page += i.customId === "lb_next" ? 1 : -1;
      await i.update({ embeds: [render()], components: [buttons()] });
    });
    collector.on("end", () => interaction.editReply({ components: [buttons(true)] }).catch(() => {}));
    return msg;
  }
}
