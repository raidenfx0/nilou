// Run with:  node --test artifacts/discord-bot/test/eco.battle.engine.test.mjs
// Dance Battle rules and balance. Pure logic: no Discord, no database.
import test from "node:test";
import assert from "node:assert/strict";

const E = await import("../src/economy/battle/engine.js");
const { gearSummary } = await import("../src/economy/items.js");
const { buildFighter, resolveRound, battleStatus, beats, ratingDelta, simulate, MOVES, TUNING, ROUNDS } = E;

const NEVER = () => 0.999;   // no dodge, no crit
const ALWAYS = () => 0;      // dodge if you can dodge, crit if you can crit
const fighter = (over = {}) => buildFighter({ id: "x", name: "X", level: 1, ...over });
const gear = (equipment) => gearSummary(equipment);
function seeded(seed) {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

// ─── the move triangle ──────────────────────────────────────────────────────

test("spin beats leap, leap beats flourish, flourish beats spin, and nothing beats itself", () => {
  assert.ok(beats("spin", "leap") && beats("leap", "flourish") && beats("flourish", "spin"));
  assert.ok(!beats("leap", "spin") && !beats("flourish", "leap") && !beats("spin", "flourish"));
  for (const m of MOVES) assert.ok(!beats(m, m));
});

test("the winner of a round deals base damage and the loser deals none", () => {
  const out = resolveRound(fighter(), fighter(), { a: "spin", b: "leap" }, NEVER);
  assert.equal(out.result.outcome, "a");
  assert.equal(out.result.b.damage, TUNING.baseDamage);
  assert.equal(out.result.a.damage, 0);
  assert.equal(out.b.hp, out.b.maxHp - TUNING.baseDamage);
  assert.equal(out.a.hp, out.a.maxHp);
  const flipped = resolveRound(fighter(), fighter(), { a: "leap", b: "spin" }, NEVER);
  assert.equal(flipped.result.outcome, "b");
});

test("rounds don't mutate the fighters they are given", () => {
  const a = fighter(), b = fighter();
  resolveRound(a, b, { a: "spin", b: "leap" }, NEVER);
  assert.equal(a.hp, a.maxHp); assert.equal(b.hp, b.maxHp); assert.equal(a.combo, 0);
});

test("the same move is a clash: both take a little, and combos reset", () => {
  const a = { ...fighter(), combo: 2 };
  const out = resolveRound(a, fighter(), { a: "leap", b: "leap" }, NEVER);
  assert.equal(out.result.outcome, "clash");
  assert.deepEqual([out.result.a.damage, out.result.b.damage], [TUNING.clashDamage, TUNING.clashDamage]);
  assert.equal(out.a.combo, 0);
});

test("winning rounds in a row builds a combo (+10% each, capped at 3), and losing resets it", () => {
  let a = fighter(), b = fighter({ level: 1 });
  b = { ...b, hp: 1000, maxHp: 1000 };
  const dmg = [];
  for (let i = 0; i < 5; i++) { const out = resolveRound(a, b, { a: "spin", b: "leap" }, NEVER); a = out.a; b = out.b; dmg.push(out.result.b.damage); }
  assert.deepEqual(dmg, [24, 26, 29, 31, 31]);          // 24, x1.1, x1.2, x1.3, capped at x1.3
  const lost = resolveRound(a, b, { a: "leap", b: "spin" }, NEVER);
  assert.equal(lost.a.combo, 0);
});

// ─── stats and perks ────────────────────────────────────────────────────────

test("a dodge negates the hit and breaks the attacker's combo", () => {
  const defender = fighter({ gear: { stats: { poise: 30 }, perks: [] } });   // capped dodge
  assert.equal(defender.dodge, TUNING.maxDodge);
  const attacker = { ...fighter(), combo: 2 };
  const out = resolveRound(attacker, defender, { a: "spin", b: "leap" }, ALWAYS);
  assert.equal(out.result.b.dodged, true);
  assert.equal(out.result.b.damage, 0);
  assert.equal(out.b.hp, defender.maxHp);
  assert.equal(out.a.combo, 0);
});

test("a critical hit multiplies damage, and Golden Spotlight makes it hit harder", () => {
  const normal = fighter({ gear: { stats: { rhythm: 99 }, perks: [] } });
  assert.equal(normal.crit, TUNING.maxCrit);
  const plain = resolveRound(normal, fighter(), { a: "spin", b: "leap" }, ALWAYS);
  assert.equal(plain.result.b.crit, true);
  assert.equal(plain.result.b.damage, Math.round(TUNING.baseDamage * 1.5));
  const golden = fighter({ gear: gear({ prop: "golden_prop" }) });
  assert.equal(golden.critMult, 1.75);
});

test("stat caps hold even with absurd gear", () => {
  const f = fighter({ gear: { stats: { grace: 999, poise: 999, rhythm: 999, vitality: 0 }, perks: [] }, buffs: { spotlight: true } });
  assert.equal(f.damageMult, TUNING.maxDamageMult);
  assert.equal(f.dodge, TUNING.maxDodge);
  assert.equal(f.crit, TUNING.maxCrit);
});

test("HP: base + level bonus (capped at 50) + vitality + tonic, rounded", () => {
  assert.equal(fighter({ level: 1 }).maxHp, 100);                                  // 100.25
  assert.equal(fighter({ level: 50 }).maxHp, 113);                                 // 100 + 12.5
  assert.equal(fighter({ level: 500 }).maxHp, 113, "the level bonus stops at 50");
  assert.equal(fighter({ gear: { stats: { vitality: 10 }, perks: [] } }).maxHp, 104);   // 100.25 + 10 x 0.4
  assert.equal(fighter({ buffs: { tonic: true } }).maxHp, 112);                    // 100.25 + 12
});

test("perk: Standing Ovation boosts only your first round win", () => {
  const a = fighter({ gear: gear({ head: "padisarah_crown" }) });
  const first = resolveRound({ ...a, damageMult: 1 }, { ...fighter(), hp: 500, maxHp: 500 }, { a: "spin", b: "leap" }, NEVER);
  assert.equal(first.result.b.damage, Math.round(24 * 1.15));
  const second = resolveRound({ ...first.a, combo: 0 }, first.b, { a: "spin", b: "leap" }, NEVER);
  assert.equal(second.result.b.damage, 24);
});

test("perk: Silken Step softens only the first hit you take", () => {
  const a = fighter();
  const b = fighter({ gear: gear({ outfit: "zubayr_silk" }) });
  const bb = { ...b, hp: 500, maxHp: 500, dodge: 0 };
  const first = resolveRound(a, bb, { a: "spin", b: "leap" }, NEVER);
  assert.equal(first.result.b.damage, Math.round(24 * 0.8));
  const second = resolveRound({ ...first.a, combo: 0 }, first.b, { a: "spin", b: "leap" }, NEVER);
  assert.equal(second.result.b.damage, 24);
});

test("perks: Relic Shield cuts damage, Hydro Splash adds to it, Spotlight adds to clashes", () => {
  const shield = { ...fighter({ gear: gear({ accessory: "stage_relic" }) }), dodge: 0, hp: 500, maxHp: 500 };
  assert.equal(resolveRound(fighter(), shield, { a: "spin", b: "leap" }, NEVER).result.b.damage, Math.round(24 * 0.95));
  const splash = fighter({ gear: gear({ prop: "water_orb" }) });
  assert.equal(resolveRound({ ...splash, damageMult: 1 }, { ...fighter(), hp: 500 }, { a: "spin", b: "leap" }, NEVER).result.b.damage, 25);
  const tiara = fighter({ gear: gear({ head: "sunlit_tiara" }) });
  const out = resolveRound({ ...tiara, damageMult: 1 }, { ...fighter(), damageMult: 1 }, { a: "leap", b: "leap" }, NEVER);
  assert.deepEqual([out.result.b.damage, out.result.a.damage], [9, 8], "the tiara's owner hits for +1 on a clash");
});

test("perks: winning a round heals (Hydro Bloom, Divine Damsel), never above max HP", () => {
  const healer = { ...fighter({ gear: gear({ accessory: "hydro_pearl", outfit: "costume_nilou" }) }) };
  healer.hp = healer.maxHp - 10;
  const out = resolveRound(healer, fighter(), { a: "spin", b: "leap" }, NEVER);
  assert.equal(out.result.a.heal, 2);
  assert.equal(out.a.hp, healer.hp + 2);
  const full = resolveRound(healer.hp === healer.maxHp ? healer : { ...healer, hp: healer.maxHp }, fighter(), { a: "spin", b: "leap" }, NEVER);
  assert.equal(full.result.a.heal, 0);
  assert.equal(full.a.hp, healer.maxHp);
});

test("potions: Spotlight Elixir adds damage and Lotus Tonic adds HP", () => {
  const f = fighter({ buffs: { spotlight: true, tonic: true } });
  assert.equal(f.damageMult, 1 + TUNING.spotlightBonus);
  assert.equal(f.maxHp, 100 + TUNING.tonicHp);
});

// ─── missed answers ─────────────────────────────────────────────────────────

test("not answering loses the round to a dancer who did; both missing freezes it", () => {
  const out = resolveRound(fighter(), fighter(), { a: "spin", b: null }, NEVER);
  assert.equal(out.result.outcome, "a");
  assert.equal(out.result.b.damage, 24);
  assert.equal(out.b.missedInARow, 1);
  const froze = resolveRound(fighter(), fighter(), { a: null, b: null }, NEVER);
  assert.equal(froze.result.outcome, "froze");
  assert.deepEqual([froze.a.hp, froze.b.hp], [100, 100]);
});

test("two missed rounds in a row forfeits; answering again clears the count", () => {
  let a = fighter(), b = fighter();
  for (let i = 0; i < 2; i++) { const o = resolveRound(a, b, { a: "spin", b: null }, NEVER); a = o.a; b = o.b; }
  assert.deepEqual(battleStatus(a, b, 2), { over: true, winner: "a", reason: "forfeit" });

  let c = fighter(), d = fighter();
  let o = resolveRound(c, d, { a: "spin", b: null }, NEVER); c = o.a; d = o.b;
  o = resolveRound(c, d, { a: "spin", b: "leap" }, NEVER);
  assert.equal(o.b.missedInARow, 0);
  assert.equal(battleStatus(o.a, o.b, 2).over, false);
});

test("both dancers abandoning ends it as a draw (so stakes are refunded)", () => {
  let a = fighter(), b = fighter();
  for (let i = 0; i < 2; i++) { const o = resolveRound(a, b, { a: null, b: null }, NEVER); a = o.a; b = o.b; }
  assert.deepEqual(battleStatus(a, b, 2), { over: true, winner: "draw", reason: "abandoned" });
});

// ─── ending a battle ────────────────────────────────────────────────────────

test("battle status: knockout, double knockout, decision by HP, and a tie", () => {
  const a = fighter(), b = fighter();
  assert.deepEqual(battleStatus({ ...a, hp: 0 }, b, 3), { over: true, winner: "b", reason: "knockout" });
  assert.deepEqual(battleStatus(a, { ...b, hp: 0 }, 3), { over: true, winner: "a", reason: "knockout" });
  assert.deepEqual(battleStatus({ ...a, hp: 0 }, { ...b, hp: 0 }, 3), { over: true, winner: "draw", reason: "double_knockout" });
  assert.equal(battleStatus(a, b, ROUNDS - 1).over, false);
  assert.deepEqual(battleStatus({ ...a, hp: 60 }, { ...b, hp: 40 }, ROUNDS), { over: true, winner: "a", reason: "decision" });
  assert.deepEqual(battleStatus({ ...a, hp: 50 }, { ...b, hp: 50 }, ROUNDS), { over: true, winner: "draw", reason: "tie" });
});

test("every battle ends within the round limit", () => {
  const rng = seeded(7);
  for (let i = 0; i < 500; i++) {
    let a = fighter(), b = fighter(), rounds = 0, st;
    do {
      rounds++;
      const o = resolveRound(a, b, { a: MOVES[Math.floor(rng() * 3)], b: MOVES[Math.floor(rng() * 3)] }, rng);
      a = o.a; b = o.b; st = battleStatus(a, b, rounds);
    } while (!st.over);
    assert.ok(rounds <= ROUNDS);
    assert.ok(a.hp >= 0 && b.hp >= 0 && a.hp <= a.maxHp && b.hp <= b.maxHp);
  }
});

test("rating: equal players swing +/-12, upsets swing more, and it's zero-sum", () => {
  assert.equal(ratingDelta(1000, 1000, 1), 12);
  assert.equal(ratingDelta(1000, 1000, 0), -12);
  assert.equal(ratingDelta(1000, 1000, 0.5), 0);
  assert.ok(ratingDelta(1000, 1400, 1) > 12);
  assert.ok(ratingDelta(1400, 1000, 1) < 12);
  for (const [x, y] of [[1000, 1200], [1500, 900]]) assert.ok(Math.abs(ratingDelta(x, y, 1) + ratingDelta(y, x, 0)) <= 1);
});

// ─── balance (seeded, so deterministic) ─────────────────────────────────────

const LOADOUTS = {
  none: {},
  starter: { head: "lotus_circlet", outfit: "dancers_veil", accessory: "rhythm_anklet", prop: "silk_fan" },
  mid: { head: "sunlit_tiara", outfit: "zubayr_silk", accessory: "stage_relic", prop: "water_orb" },
  best: { head: "padisarah_crown", outfit: "costume_nilou", accessory: "hydro_pearl", prop: "golden_prop" },
};
const mk = (loadout, level = 20, buffs = {}) => fighter({ level, gear: gear(LOADOUTS[loadout]), buffs });
const randomMove = (_r, _me, _opp, r) => MOVES[Math.floor(r() * 3)];
function winRate(fa, fb, pickA = randomMove, pickB = randomMove, n = 6000, seed = 99) {
  const rng = seeded(seed);
  let a = 0;
  for (let i = 0; i < n; i++) if (simulate(fa(), fb(), pickA, pickB, rng) === "a") a++;
  return a / n;
}

test("balance: identical dancers are even", () => {
  const r = winRate(() => mk("none"), () => mk("none"));
  assert.ok(r > 0.45 && r < 0.55, `got ${r}`);
});

test("balance: better gear helps, with bounded advantage (starter ~55%, rare ~61%, best ~68%)", () => {
  const starter = winRate(() => mk("starter"), () => mk("none"));
  const mid = winRate(() => mk("mid"), () => mk("none"));
  const best = winRate(() => mk("best"), () => mk("none"));
  assert.ok(starter > 0.52 && starter < 0.60, `starter ${starter}`);
  assert.ok(mid > 0.57 && mid < 0.66, `mid ${mid}`);
  assert.ok(best > 0.63 && best < 0.72, `best ${best}`);
  assert.ok(starter < mid && mid < best, "tiers are ordered");
});

test("balance: level and potions matter a little, not a lot", () => {
  const lvl = winRate(() => mk("none", 50), () => mk("none", 1));
  assert.ok(lvl > 0.54 && lvl < 0.64, `level 50 vs 1: ${lvl}`);
  const potions = winRate(() => mk("none", 20, { spotlight: true, tonic: true }), () => mk("none"));
  assert.ok(potions > 0.54 && potions < 0.65, `potions: ${potions}`);
});

test("balance: SKILL beats gear. Reading an opponent's habit beats the best loadout", () => {
  const counter = (m) => MOVES.find((x) => beats(x, m));
  const habitual = () => { let last = null; return (_r, _me, _opp, rg) => { const m = last && rg() < 0.6 ? last : MOVES[Math.floor(rg() * 3)]; last = m; return m; }; };
  const watcher = (_r, _me, opp, rg) => (opp.lastMove ? counter(opp.lastMove) : MOVES[Math.floor(rg() * 3)]);
  const rng = seeded(5);
  let wins = 0; const N = 3000;
  for (let i = 0; i < N; i++) {
    let fa = mk("none"), fb = mk("best"), lastB = null, w = null;
    const pickB = habitual();
    for (let round = 1; !w; round++) {
      const ma = watcher(round, fa, { ...fb, lastMove: lastB }, rng);
      const mb = pickB(round, fb, fa, rng);
      const o = resolveRound(fa, fb, { a: ma, b: mb }, rng); fa = o.a; fb = o.b; lastB = mb;
      const st = battleStatus(fa, fb, round); if (st.over) w = st.winner;
    }
    if (w === "a") wins++;
  }
  assert.ok(wins / N > 0.8, `an ungeared player who reads the opponent wins ${(wins / N * 100).toFixed(0)}%`);
});
