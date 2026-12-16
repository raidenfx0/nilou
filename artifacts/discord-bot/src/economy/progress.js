/**
 * Levels, ranks and EXP maths. ONE copy, used by the economy commands, chat XP and the dashboard
 * (it used to be pasted into economy.js and messageCreate.js, and the two could drift apart).
 *
 * The EXP table is unchanged through level 21 so nobody loses a level. After that every level costs
 * 2% more than the one before it, which makes Idol (35) = 321,254 EXP and Legend (50) = 658,738 EXP.
 */

/** Total EXP needed to reach level 1..21 (index = level - 1). Unchanged from the original table. */
const BASE_TABLE = [0, 100, 300, 600, 1100, 1800, 2700, 3800, 5200, 7000, 9200,
  12000, 15500, 19700, 24800, 31000, 38500, 47500, 58000, 70500, 85000];

export const BASE_MAX_LEVEL = BASE_TABLE.length;      // 21
export const MAX_LEVEL = 150;                         // a ceiling so maths and loops stay bounded
const GROWTH = 1.02;
const LAST_BASE_COST = BASE_TABLE[BASE_MAX_LEVEL - 1] - BASE_TABLE[BASE_MAX_LEVEL - 2];  // 14,500

export const RANKS = [
  { name: "Stagehand",    minLevel: 1 },
  { name: "Performer",    minLevel: 5 },
  { name: "Soloist",      minLevel: 10 },
  { name: "Star",         minLevel: 20 },
  { name: "Idol",         minLevel: 35 },
  { name: "Legend",       minLevel: 50 },
  { name: "Grand Legend", minLevel: 75 },
  { name: "Mythic",       minLevel: 100 },
];

// Totals for every level, built once. Each level past 21 costs round(14,500 x 1.02^k) more than
// the one before; rounding the cost per level (not the running total) is what reproduces the
// spec's anchor values exactly.
const TOTALS = (() => {
  const t = [...BASE_TABLE];
  for (let lv = BASE_MAX_LEVEL + 1; lv <= MAX_LEVEL; lv++) {
    t.push(t[lv - 2] + Math.round(LAST_BASE_COST * Math.pow(GROWTH, lv - BASE_MAX_LEVEL)));
  }
  return t;
})();

/** Total EXP required to reach `level` (level 1 = 0). */
export function expForLevel(level) {
  const lv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(level) || 1));
  return TOTALS[lv - 1];
}

export function levelFromExp(exp) {
  const e = Math.max(0, Number(exp) || 0);
  let lo = 1, hi = MAX_LEVEL;                         // binary search: expForLevel is increasing
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (expForLevel(mid) <= e) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export function rankForLevel(level) {
  let rank = RANKS[0].name;
  for (const r of RANKS) if (level >= r.minLevel) rank = r.name;
  return rank;
}

/** Everything a progress bar or profile card needs, from raw EXP. */
export function progressFor(exp) {
  const e = Math.max(0, Number(exp) || 0);
  const level = levelFromExp(e);
  const floor = expForLevel(level);
  const atMax = level >= MAX_LEVEL;
  const ceiling = atMax ? floor : expForLevel(level + 1);
  const into = e - floor;
  const needed = Math.max(1, ceiling - floor);
  const pct = atMax ? 100 : Math.min(100, Math.floor((into / needed) * 100));
  const next = RANKS.find((r) => r.minLevel > level) ?? null;
  return { level, rank: rankForLevel(level), exp: e, into, needed, pct, nextLevelAt: ceiling, nextRank: next };
}

/** ▰▰▰▱▱▱▱▱▱▱ 30%: one progress-bar style everywhere. */
export function progressBar(pct, blocks = 10) {
  const filled = Math.max(0, Math.min(blocks, Math.round((pct / 100) * blocks)));
  return "▰".repeat(filled) + "▱".repeat(blocks - filled);
}
