/**
 * Item catalog: consumables (activated with /economy use) and gear (worn in four slots, used in
 * dance battles and shown on the Nilou sprite). Prices and ids of the original seven shop items
 * are unchanged.
 */

export const SLOTS = ["head", "outfit", "accessory", "prop"];
export const SLOT_LABEL = { head: "Headpiece", outfit: "Outfit", accessory: "Accessory", prop: "Prop" };

export const RARITY = {
  common:    { name: "Common",    color: 0x9aa3ad, hex: "#9aa3ad", order: 1 },
  rare:      { name: "Rare",      color: 0x4a90d9, hex: "#4a90d9", order: 2 },
  epic:      { name: "Epic",      color: 0xa855f7, hex: "#a855f7", order: 3 },
  legendary: { name: "Legendary", color: 0xf1c40f, hex: "#f1c40f", order: 4 },
};

/** What each battle stat does (see battle/engine.js). */
export const STAT_LABEL = {
  grace: "Grace",       // +0.4% damage per point
  poise: "Poise",       // +0.4% chance to sidestep a hit per point (max 12%)
  rhythm: "Rhythm",     // +0.6% critical chance per point (max 20% total)
  vitality: "Vitality", // +0.4 max HP per point
};

const consumable = (o) => ({ type: "consumable", ...o });
const gear = (o) => ({ type: "gear", ...o });

export const ITEMS = {
  // ── consumables ─────────────────────────────────────────────────────────────
  grace_blessing: consumable({
    id: "grace_blessing", name: "Grace Blessing", emoji: "🌸", rarity: "rare", price: 500, tcPrice: 50,
    desc: "Doubles your next /perform reward.",
    use: { buff: "grace", charges: 1 },
  }),
  moonlit_applause: consumable({
    id: "moonlit_applause", name: "Moonlit Applause", emoji: "🌙", rarity: "rare", price: 1000, tcPrice: 100,
    desc: "+20% EXP for 1 hour.",
    use: { buff: "moonlit", durationMs: 60 * 60_000 },
  }),
  padisarah_bouquet: consumable({
    id: "padisarah_bouquet", name: "Padisarah Bouquet", emoji: "🌺", rarity: "rare", price: 800, tcPrice: 80,
    desc: "+50% coins from your next /collect drop.",
    use: { buff: "bouquet", charges: 1 },
  }),
  curtain_call: consumable({
    id: "curtain_call", name: "Curtain Call", emoji: "🎪", rarity: "epic", price: 3000, tcPrice: 300,
    desc: "+100% fame for 24 hours.",
    use: { buff: "curtain", durationMs: 24 * 60 * 60_000 },
  }),
  spotlight_elixir: consumable({
    id: "spotlight_elixir", name: "Spotlight Elixir", emoji: "✨", rarity: "rare", price: 600, tcPrice: 60,
    desc: "+10% dance damage for your next 3 battles.",
    use: { buff: "spotlight", charges: 3 },
  }),
  lotus_tonic: consumable({
    id: "lotus_tonic", name: "Lotus Tonic", emoji: "🪷", rarity: "rare", price: 600, tcPrice: 60,
    desc: "+12 max HP for your next 3 battles.",
    use: { buff: "tonic", charges: 3 },
  }),

  // ── headpieces ──────────────────────────────────────────────────────────────
  lotus_circlet: gear({
    id: "lotus_circlet", name: "Lotus Circlet", emoji: "🪷", slot: "head", rarity: "common", price: 1500, tcPrice: 150,
    desc: "A circlet of woven lotus petals.", stats: { grace: 1, vitality: 3 },
  }),
  sunlit_tiara: gear({
    id: "sunlit_tiara", name: "Sunlit Tiara", emoji: "👑", slot: "head", rarity: "rare", price: 4000, tcPrice: 400,
    desc: "Catches every spotlight on the stage.", stats: { grace: 3, rhythm: 3 },
    perk: { id: "tie_chip", name: "Spotlight", text: "Clashes (same move) deal +1 extra damage.", value: 1 },
  }),
  padisarah_crown: gear({
    id: "padisarah_crown", name: "Padisarah Crown", emoji: "👑", slot: "head", rarity: "epic", price: 9000, tcPrice: 900,
    desc: "Worn by the finest dancers of the Zubayr Theater.", stats: { grace: 7, poise: 6, rhythm: 4 },
    perk: { id: "opening_surge", name: "Standing Ovation", text: "Your first round win deals +15% damage.", value: 0.15 },
  }),

  // ── outfits ─────────────────────────────────────────────────────────────────
  dancers_veil: gear({
    id: "dancers_veil", name: "Dancer's Veil", emoji: "🧣", slot: "outfit", rarity: "common", price: 1500, tcPrice: 150,
    desc: "Light silk that flows with every step.", stats: { poise: 2, vitality: 3 },
  }),
  zubayr_silk: gear({
    id: "zubayr_silk", name: "Zubayr Silk Dress", emoji: "👘", slot: "outfit", rarity: "rare", price: 4500, tcPrice: 450,
    desc: "Teal and gold, tailored for the main stage.", stats: { poise: 4, vitality: 6 },
    perk: { id: "silken_step", name: "Silken Step", text: "The first hit you take each battle is reduced by 20%.", value: 0.2 },
  }),
  costume_nilou: gear({
    id: "costume_nilou", name: "Nilou Costume", emoji: "👗", slot: "outfit", rarity: "legendary", price: 10000, tcPrice: 1000,
    desc: "Wear the outfit of the Divine Damsel herself.", stats: { grace: 6, poise: 5, rhythm: 5, vitality: 12 },
    perk: { id: "divine_damsel", name: "Divine Damsel", text: "+3% damage, and heal 1 HP whenever you win a round.", damage: 0.03, heal: 1 },
  }),

  // ── accessories ─────────────────────────────────────────────────────────────
  rhythm_anklet: gear({
    id: "rhythm_anklet", name: "Rhythm Anklet", emoji: "📿", slot: "accessory", rarity: "common", price: 1200, tcPrice: 120,
    desc: "Tiny bells that keep the beat.", stats: { rhythm: 3, poise: 1 },
  }),
  stage_relic: gear({
    id: "stage_relic", name: "Stage Relic", emoji: "⭐", slot: "accessory", rarity: "rare", price: 2000, tcPrice: 200,
    desc: "A rare collectible from the Zubayr Theater.", stats: { vitality: 6, poise: 2 },
    perk: { id: "relic_shield", name: "Relic Shield", text: "Take 5% less damage.", value: 0.05 },
  }),
  hydro_pearl: gear({
    id: "hydro_pearl", name: "Hydro Pearl Charm", emoji: "🫧", slot: "accessory", rarity: "epic", price: 8000, tcPrice: 800,
    desc: "A pearl that hums with flowing water.", stats: { vitality: 12, poise: 5 },
    perk: { id: "hydro_bloom", name: "Hydro Bloom", text: "Heal 1 HP whenever you win a round.", heal: 1 },
  }),

  // ── props ───────────────────────────────────────────────────────────────────
  silk_fan: gear({
    id: "silk_fan", name: "Silk Fan", emoji: "🪭", slot: "prop", rarity: "common", price: 1000, tcPrice: 100,
    desc: "A painted fan for graceful turns.", stats: { grace: 2, rhythm: 2 },
  }),
  water_orb: gear({
    id: "water_orb", name: "Water Orb", emoji: "🔵", slot: "prop", rarity: "rare", price: 3500, tcPrice: 350,
    desc: "A sphere of dancing water.", stats: { grace: 4, rhythm: 2 },
    perk: { id: "hydro_splash", name: "Hydro Splash", text: "Winning a round deals +1 extra damage.", value: 1 },
  }),
  golden_prop: gear({
    id: "golden_prop", name: "Golden Prop", emoji: "🏆", slot: "prop", rarity: "legendary", price: 5000, tcPrice: 500,
    desc: "A legendary theater artifact.", stats: { grace: 9, rhythm: 6 },
    perk: { id: "golden_spotlight", name: "Golden Spotlight", text: "Critical hits deal x1.75 instead of x1.5.", value: 1.75 },
  }),
};

export const getItem = (id) => ITEMS[id] ?? null;
export const isGear = (id) => ITEMS[id]?.type === "gear";
export const itemLabel = (item) => `${item.emoji} ${item.name}`;

/** Shop shelves, in display order. */
export const SHOP_CATEGORIES = {
  consumables: Object.values(ITEMS).filter((i) => i.type === "consumable"),
  gear: Object.values(ITEMS)
    .filter((i) => i.type === "gear")
    .sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot) || RARITY[a.rarity].order - RARITY[b.rarity].order),
};
export const SHOP_ITEMS = [...SHOP_CATEGORIES.consumables, ...SHOP_CATEGORIES.gear];

/** Add up the stats and collect the perks of the items worn in each slot. */
export function gearSummary(equipment = {}) {
  const stats = { grace: 0, poise: 0, rhythm: 0, vitality: 0 };
  const perks = [];
  const worn = [];
  for (const slot of SLOTS) {
    const item = ITEMS[equipment[slot]];
    if (!item || item.type !== "gear" || item.slot !== slot) continue;   // ignore stale or wrong-slot entries
    worn.push(item);
    for (const [k, v] of Object.entries(item.stats)) stats[k] += v;
    if (item.perk) perks.push(item.perk);
  }
  return { stats, perks, worn };
}

/** Multipliers from active buffs, for the commands that grant EXP, fame and drops. */
export function buffMultipliers(buffs = {}) {
  return {
    exp: buffs.moonlit ? 1.2 : 1,
    fame: buffs.curtain ? 2 : 1,
    bouquet: Boolean(buffs.bouquet),
    grace: Boolean(buffs.grace),
  };
}
