import {
  SlashCommandBuilder, EmbedBuilder, AttachmentBuilder, ActionRowBuilder, StringSelectMenuBuilder, ComponentType,
} from "discord.js";
import { NILOU_RED } from "../theme.js";
import { getAccount, getInventory, getEquipment, equipItem, unequipSlot } from "../economy/core.js";
import { progressFor } from "../economy/progress.js";
import { ITEMS, SLOTS, SLOT_LABEL, RARITY, gearSummary } from "../economy/items.js";
import { buildFighter } from "../economy/battle/engine.js";
import { cleanEquipment } from "../economy/battle/sprites.js";
import { renderLoadoutCard } from "../economy/battle/card.js";
import { getStats } from "../economy/battle/store.js";

export const data = new SlashCommandBuilder()
  .setName("loadout")
  .setDescription("Dress your dancer in the gear you own 👗")
  .addUserOption((o) => o.setName("user").setDescription("Peek at someone else's dancer"));

const cleanName = (n) => String(n ?? "").replace(/[*_~|`\\<>@#]/g, "").trim().slice(0, 24) || "Dancer";

/** The loadout message for a player: the card image, and (for the owner) one select menu per slot. */
export async function buildLoadoutView(user, displayName, { editable }) {
  const [account, inventory, equipmentRaw, stats] = await Promise.all([getAccount(user.id), getInventory(user.id), getEquipment(user.id), getStats(user.id)]);
  const equipment = cleanEquipment(equipmentRaw);
  const gear = gearSummary(equipment);
  const p = progressFor(account.exp);
  const fighter = buildFighter({ id: user.id, name: displayName, level: p.level, gear });

  const png = await renderLoadoutCard({
    name: displayName, level: p.level, rank: p.rank, rating: stats.rating, equipment,
    derived: {
      hp: fighter.maxHp,
      damagePct: Math.round((fighter.damageMult - 1) * 100),
      sidestepPct: Math.round(fighter.dodge * 100),
      critPct: Math.round(fighter.crit * 100),
    },
    perks: gear.perks,
  });

  const ownedGear = Object.keys(inventory).map((id) => ITEMS[id]).filter((i) => i?.type === "gear");
  const embed = new EmbedBuilder().setColor(NILOU_RED)
    .setTitle(`✦ ${displayName}'s Loadout 👗`)
    .setImage("attachment://loadout.png")
    .setFooter({ text: "Nilou pixel art by WrioDrocher415 · Nilou © HoYoverse" });
  if (ownedGear.length === 0) {
    embed.setDescription(editable
      ? "You don't own any gear yet. Browse the **Gear** shelf with `/economy shop` to dress your dancer!"
      : "No gear yet.");
  } else if (editable) {
    embed.setDescription("Pick an item for each slot below. Gear helps in `/battle queue` matches.");
  }

  const components = [];
  if (editable && ownedGear.length) {
    for (const slot of SLOTS) {
      const mine = ownedGear.filter((i) => i.slot === slot).sort((a, b) => RARITY[b.rarity].order - RARITY[a.rarity].order).slice(0, 24);
      const current = ITEMS[equipment[slot]];
      const menu = new StringSelectMenuBuilder()
        .setCustomId(`lo:${slot}`)
        .setPlaceholder(`${SLOT_LABEL[slot]}: ${current ? current.name : "empty"}`)
        .addOptions(
          { label: "Nothing", value: "none", description: `Take off your ${SLOT_LABEL[slot].toLowerCase()}`, default: !current },
          ...mine.map((i) => ({ label: i.name, value: i.id, description: `${RARITY[i.rarity].name}${i.perk ? ` · ${i.perk.name}` : ""}`.slice(0, 100), emoji: i.emoji, default: i.id === equipment[slot] })),
        );
      components.push(new ActionRowBuilder().addComponents(menu));
    }
  }
  return {
    embeds: [embed],
    files: [new AttachmentBuilder(png, { name: "loadout.png", description: `${displayName}'s dancer wearing their equipped gear` })],
    attachments: [],
    components,
    allowedMentions: { parse: [] },
  };
}

export async function execute(interaction) {
  const target = interaction.options.getUser("user");
  const subject = target ?? interaction.user;
  const editable = !target || target.id === interaction.user.id;
  await interaction.deferReply();

  const name = cleanName(editable ? (interaction.member?.displayName ?? interaction.user.displayName ?? interaction.user.username)
    : (interaction.guild?.members.cache.get(subject.id)?.displayName ?? subject.displayName ?? subject.username));
  const message = await interaction.editReply(await buildLoadoutView(subject, name, { editable }));
  if (!editable) return;

  const collector = message.createMessageComponentCollector({
    componentType: ComponentType.StringSelect, time: 180_000, filter: (i) => i.user.id === interaction.user.id,
  });
  collector.on("collect", async (i) => {
    try {
      const slot = i.customId.slice(3);
      const value = i.values[0];
      if (!SLOTS.includes(slot)) return i.deferUpdate();
      if (value === "none") await unequipSlot(i.user.id, slot);
      else if (ITEMS[value]?.slot !== slot || !(await equipItem(i.user.id, slot, value))) {
        return i.reply({ content: "🌸 You don't own that item.", ephemeral: true });
      }
      await i.update(await buildLoadoutView(subject, name, { editable: true }));
    } catch (err) {
      console.error("❌ Loadout update failed:", err?.message || err);
      await i.reply({ content: "🌸 Couldn't update that just now.", ephemeral: true }).catch(() => {});
    }
  });
  collector.on("end", () => interaction.editReply({ components: [] }).catch(() => {}));
}
