/**
 * Dance Battle engine: pure rules, no Discord and no database, so it can be tested and balanced
 * with simulations.
 *
 * Each round both dancers secretly pick a move. The moves form a triangle: Spin beats Leap, Leap
 * beats Flourish, Flourish beats Spin. The winner of the round deals damage; the same move is a
 * "clash" where both take a little. Gear adds four stats and a few perks; consumables add buffs.
 * A battle is at most ROUNDS rounds; the dancer with more HP left wins.
 */

export const MOVES = ["spin", "leap", "flourish"];
export const MOVE_INFO = {
  spin:     { label: "Spin",     emoji: "🌀" },
  leap:     { label: "Leap",     emoji: "🦋" },
  flourish: { label: "Flourish", emoji: "🎀" },
};
const BEATS = { spin: "leap", leap: "flourish", flourish: "spin" };

export const ROUNDS = 7;
export const MAX_COMBO = 3;

export const TUNING = {
  baseHp: 100,
  hpPerLevel: 0.25,         // up to level 50 (+12 HP)
  hpPerVitality: 0.4,
  baseDamage: 24,
  clashDamage: 8,
  damagePerGrace: 0.004,
  comboBonus: 0.10,         // per consecutive round won, up to MAX_COMBO
  dodgePerPoise: 0.004,
  maxDodge: 0.12,
  baseCrit: 0.05,
  critPerRhythm: 0.006,
  maxCrit: 0.20,
  critMult: 1.5,
  maxDamageMult: 1.25,
  maxReduction: 0.2,
  spotlightBonus: 0.10,
  tonicHp: 12,
};

/**
 * Turn a player's level, worn gear and active battle buffs into a fighter.
 * gear: { stats: {grace, poise, rhythm, vitality}, perks: [...] } (see items.gearSummary)
 * buffs: { spotlight?: true, tonic?: true }
 */
export function buildFighter({ id, name, level = 1, gear = { stats: {}, perks: [] }, buffs = {} }) {
  const s = { grace: 0, poise: 0, rhythm: 0, vitality: 0, ...gear.stats };
  const perks = Object.fromEntries((gear.perks ?? []).map((p) => [p.id, p]));
  const T = TUNING;

  const maxHp = Math.round(T.baseHp + Math.min(level, 50) * T.hpPerLevel + s.vitality * T.hpPerVitality + (buffs.tonic ? T.tonicHp : 0));
  const damageMult = Math.min(
    T.maxDamageMult,
    1 + s.grace * T.damagePerGrace + (buffs.spotlight ? T.spotlightBonus : 0) + (perks.divine_damsel?.damage ?? 0),
  );
  return {
    id, name, level,
    stats: s,
    perks,
    maxHp,
    hp: maxHp,
    damageMult,
    dodge: Math.min(T.maxDodge, s.poise * T.dodgePerPoise),
    crit: Math.min(T.maxCrit, T.baseCrit + s.rhythm * T.critPerRhythm),
    critMult: perks.golden_spotlight?.value ?? T.critMult,
    reduction: Math.min(T.maxReduction, perks.relic_shield?.value ?? 0),
    combo: 0,
    hasWon: false,           // for the opening-surge perk
    firstHitTaken: false,    // for the silken-step perk
    missedInARow: 0,
  };
}

/** Does move `a` beat move `b`? */
export const beats = (a, b) => BEATS[a] === b;

const clone = (f) => ({ ...f });

/**
 * Resolve one round. `moves` = { a, b } with a move name or null (the dancer didn't answer in time).
 * Returns { a, b, events } where a and b are the fighters AFTER the round (new objects) and events
 * describe what happened for the battle card.
 */
export function resolveRound(fa, fb, moves, rng = Math.random) {
  const a = clone(fa), b = clone(fb);
  const result = {
    outcome: null,                       // "a" | "b" | "clash" | "froze"
    moves: { a: moves.a ?? null, b: moves.b ?? null },
    a: { damage: 0, heal: 0, crit: false, dodged: false },   // what happened TO each dancer: damage taken, heal gained
    b: { damage: 0, heal: 0, crit: false, dodged: false },
  };

  // Missed answers: one miss hands the round to the other dancer; two misses is a frozen round.
  a.missedInARow = moves.a ? 0 : a.missedInARow + 1;
  b.missedInARow = moves.b ? 0 : b.missedInARow + 1;

  if (!moves.a && !moves.b) {
    result.outcome = "froze";
    a.combo = b.combo = 0;
    return { a, b, result };
  }

  const clash = moves.a && moves.b && moves.a === moves.b;
  if (clash) {
    result.outcome = "clash";
    // Each dancer hits the other: [attacker, target, which side the damage is recorded against]
    for (const [self, other, target] of [[a, b, "b"], [b, a, "a"]]) {
      const bonus = self.perks.tie_chip?.value ?? 0;
      const dmg = Math.max(1, Math.round(TUNING.clashDamage * self.damageMult + bonus));
      other.hp = Math.max(0, other.hp - dmg);
      result[target].damage += dmg;
    }
    a.combo = b.combo = 0;
    return { a, b, result };
  }

  // Someone won the round (by the triangle, or because the other didn't answer).
  const aWins = !moves.b || (moves.a && beats(moves.a, moves.b));
  const [winner, loser, w, l] = aWins ? [a, b, "a", "b"] : [b, a, "b", "a"];
  result.outcome = w;

  loser.combo = 0;
  const dodged = rng() < loser.dodge;
  if (dodged) {
    result[l].dodged = true;
    winner.combo = 0;                                         // a sidestep breaks the attacker's rhythm
  } else {
    let dmg = TUNING.baseDamage * winner.damageMult;
    dmg *= 1 + TUNING.comboBonus * Math.min(winner.combo, MAX_COMBO);
    if (!winner.hasWon && winner.perks.opening_surge) dmg *= 1 + winner.perks.opening_surge.value;
    if (rng() < winner.crit) { dmg *= winner.critMult; result[l].crit = true; }
    dmg += winner.perks.hydro_splash?.value ?? 0;
    dmg *= 1 - loser.reduction;
    if (!loser.firstHitTaken && loser.perks.silken_step) dmg *= 1 - loser.perks.silken_step.value;
    loser.firstHitTaken = true;

    const dealt = Math.max(1, Math.round(dmg));
    loser.hp = Math.max(0, loser.hp - dealt);
    result[l].damage = dealt;
    winner.combo = Math.min(MAX_COMBO, winner.combo + 1);
  }
  winner.hasWon = true;

  // Healing perks trigger on winning a round, even if the hit was sidestepped.
  const healAmount = (winner.perks.hydro_bloom?.heal ?? 0) + (winner.perks.divine_damsel?.heal ?? 0);
  if (healAmount > 0 && winner.hp > 0) {
    const heal = Math.min(winner.maxHp - winner.hp, healAmount);
    winner.hp += heal;
    result[w].heal = heal;
  }
  return { a, b, result };
}

/**
 * Is the battle over? `round` is how many rounds have been played.
 * Returns { over, winner: "a" | "b" | "draw" | null, reason }.
 */
export function battleStatus(a, b, round) {
  if (a.missedInARow >= 2 && b.missedInARow >= 2) return { over: true, winner: "draw", reason: "abandoned" };
  if (a.missedInARow >= 2) return { over: true, winner: "b", reason: "forfeit" };
  if (b.missedInARow >= 2) return { over: true, winner: "a", reason: "forfeit" };
  if (a.hp <= 0 && b.hp <= 0) return { over: true, winner: "draw", reason: "double_knockout" };
  if (a.hp <= 0) return { over: true, winner: "b", reason: "knockout" };
  if (b.hp <= 0) return { over: true, winner: "a", reason: "knockout" };
  if (round >= ROUNDS) {
    if (a.hp === b.hp) return { over: true, winner: "draw", reason: "tie" };
    return { over: true, winner: a.hp > b.hp ? "a" : "b", reason: "decision" };
  }
  return { over: false, winner: null, reason: null };
}

/** Elo-style rating change for dancer A. score: 1 win, 0.5 draw, 0 loss. */
export function ratingDelta(ratingA, ratingB, score, k = 24) {
  const expected = 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
  return Math.round(k * (score - expected));
}

/** Play a whole battle with two strategies (used by the balance tests). Returns "a" | "b" | "draw". */
export function simulate(fa, fb, pickA, pickB, rng = Math.random) {
  let a = fa, b = fb, round = 0;
  for (;;) {
    round++;
    const out = resolveRound(a, b, { a: pickA(round, a, b, rng), b: pickB(round, b, a, rng) }, rng);
    a = out.a; b = out.b;
    const st = battleStatus(a, b, round);
    if (st.over) return st.winner;
  }
}
