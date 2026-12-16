/**
 * Renders sample battle cards so you can look at the art without running the bot:
 *   node tools/preview-battle-card.mjs [outDir=/tmp]
 */
import { writeFileSync } from "node:fs";
import { renderBattleCard } from "../src/economy/battle/card.js";
import { buildFighter, resolveRound } from "../src/economy/battle/engine.js";
import { gearSummary } from "../src/economy/items.js";

const out = process.argv[2] ?? "/tmp";
const best = { head: "padisarah_crown", outfit: "costume_nilou", accessory: "hydro_pearl", prop: "golden_prop" };
const mid = { head: "sunlit_tiara", outfit: "zubayr_silk", accessory: "stage_relic", prop: "water_orb" };
const starter = { head: "lotus_circlet", outfit: "dancers_veil", accessory: "rhythm_anklet", prop: "silk_fan" };

const mk = (name, level, equipment, rating, rank) => ({
  fighter: buildFighter({ id: name, name, level, gear: gearSummary(equipment) }), equipment, rating, rank,
});
const A = mk("Raiden", 34, best, 1042, "Star"), B = mk("Aloy_Fan_99", 12, starter, 988, "Soloist");
const asView = (a, b, extra) => ({
  a: { ...a.fighter, rank: a.rank, rating: a.rating, equipment: a.equipment },
  b: { ...b.fighter, rank: b.rank, rating: b.rating, equipment: b.equipment },
  rounds: 7, seed: "preview", ...extra,
});

writeFileSync(`${out}/battle-1-start.png`, await renderBattleCard(asView(A, B, { round: 1, last: null, end: null })));

// two rounds in, with a crit forced so the number shows
const r1 = resolveRound(A.fighter, B.fighter, { a: "spin", b: "leap" }, () => 0.001);
const r2 = resolveRound(r1.a, r1.b, { a: "leap", b: "flourish" }, () => 0.999);
writeFileSync(`${out}/battle-2-mid.png`, await renderBattleCard({
  ...asView({ ...A, fighter: r2.a }, { ...B, fighter: r2.b }, { round: 3, last: { moves: { a: "leap", b: "flourish" }, result: r2.result }, end: null }),
}));

const lowB = { ...B.fighter, hp: 7 };
writeFileSync(`${out}/battle-3-victory.png`, await renderBattleCard(asView({ ...A, fighter: { ...A.fighter, hp: 61, combo: 3 } }, { ...B, fighter: lowB }, {
  round: 5, last: null, end: { winner: "a", reason: "decision", lineA: "+194 COINS · +12", lineB: "-100 COINS · -12" },
})));

const M = mk("Nilou_Main", 20, mid, 1010, "Star");
writeFileSync(`${out}/battle-4-clash.png`, await renderBattleCard(asView(M, mk("NoGear", 3, {}, 1000, "Stagehand"), {
  round: 2, last: { moves: { a: "spin", b: "spin" }, result: { outcome: "clash", moves: { a: "spin", b: "spin" }, a: { damage: 9, heal: 0, crit: false, dodged: false }, b: { damage: 8, heal: 0, crit: false, dodged: false } } }, end: null,
})));
console.log("wrote 4 preview cards to", out);

// ── loadout card and shop shelves ──
import { renderLoadoutCard, renderShelf } from "../src/economy/battle/card.js";
import { SHOP_CATEGORIES } from "../src/economy/items.js";
writeFileSync(`${out}/loadout.png`, await renderLoadoutCard({
  name: "Raiden", level: 34, rank: "Star", rating: 1042, equipment: best,
  derived: { hp: 126, damagePct: 11, sidestepPct: 4, critPct: 10 },
  perks: gearSummary(best).perks,
}));
writeFileSync(`${out}/shelf-gear.png`, await renderShelf(SHOP_CATEGORIES.gear));
writeFileSync(`${out}/shelf-consumables.png`, await renderShelf(SHOP_CATEGORIES.consumables));
console.log("wrote loadout + shelves");
