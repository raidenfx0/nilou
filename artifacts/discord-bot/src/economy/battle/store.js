/**
 * Dance Battle persistence: stake escrow, payouts, refunds, stats and ratings.
 *
 * Money rules
 *  - Both stakes are taken in ONE transaction when a match starts (if either player can't pay,
 *    nothing is taken). The battle row (status "active") is the escrow record.
 *  - A battle is settled at most once: the status flips active -> done with a guarded UPDATE, and
 *    only the caller that flips it pays out. Draws and abandoned battles refund both stakes.
 *  - Anything still "active" long after it could have finished (the bot restarted mid-battle) is
 *    refunded by sweepStale().
 *  - Anti-farming: a tax on the pot, a limit on rated/staked battles per pair per day, and a daily
 *    cap on battles that pay EXP and fame.
 */
import { pool } from "../../db/index.js";
import { withTx, applyDelta, ledgerCount } from "../core.js";
import { ratingDelta } from "./engine.js";

export const STAKE_TIERS = [0, 100, 500, 2000, 10000];
export const BATTLE_TAX = 0.03;
export const MAX_STAKE_SHARE = 0.5;
export const MIN_STAKE_LEVEL = 5;
export const PAIR_LIMIT = 3;                 // rated / staked battles between the same two players per 24h
export const DAILY_REWARDED = 20;            // battles per day that pay EXP and fame
export const START_RATING = 1000;
const DAY = 86_400_000;

export const REWARDS = {
  win:          { exp: 40, fame: 25 },
  lose:         { exp: 12, fame: 0 },
  draw:         { exp: 15, fame: 5 },
  friendlyWin:  { exp: 20, fame: 10 },
  friendlyLose: { exp: 8,  fame: 0 },
};

const num = (v) => Number(v) || 0;

export async function getStats(userId, db = pool) {
  const r = await db.query("SELECT * FROM eco_battle_stats WHERE user_id = $1", [userId]);
  const row = r.rows[0];
  return {
    userId, wins: num(row?.wins), losses: num(row?.losses), draws: num(row?.draws), streak: num(row?.streak),
    bestStreak: num(row?.best_streak), rating: row ? num(row.rating) : START_RATING,
  };
}

/** Battles finished between two players in the last 24 hours (either order). */
export async function pairBattlesToday(p1, p2, { now = Date.now(), db = pool, excludeId = null } = {}) {
  const r = await db.query(
    `SELECT COUNT(*)::int AS n FROM eco_battles
      WHERE status = 'done' AND id <> COALESCE($4, '') AND created_at > to_timestamp($3 / 1000.0)
        AND ((p1 = $1 AND p2 = $2) OR (p1 = $2 AND p2 = $1))`,
    [p1, p2, now - DAY, excludeId],
  );
  return num(r.rows[0].n);
}

/**
 * Take both stakes and record the battle, atomically.
 * Resolves { ok: true } or { ok: false, short: "p1" | "p2" } (that player can't cover the stake).
 */
export async function openEscrow({ id, p1, p2, stake }) {
  return withTx(async (db) => {
    if (stake > 0) {
      for (const [who, userId] of [["p1", p1], ["p2", p2]]) {
        const paid = await applyDelta(userId, { coins: -stake }, { reason: "battle_stake", source: "battle", meta: { battle: id }, db });
        if (!paid) { throw Object.assign(new Error("short"), { short: who }); }
      }
    }
    await db.query("INSERT INTO eco_battles (id, p1, p2, stake) VALUES ($1, $2, $3, $4)", [id, p1, p2, stake]);
    return { ok: true };
  }).catch((err) => {
    if (err.short) return { ok: false, short: err.short };
    throw err;
  });
}

const rewardCap = async (userId, db, now) =>
  (await ledgerCount(userId, { reason: "battle_reward", sinceMs: now - DAY, db })) < DAILY_REWARDED;

/**
 * Pay out a finished battle exactly once. `outcome` is "p1", "p2" or "draw".
 * Resolves null if it was already settled (or refunded); otherwise a result for each player:
 * { coins (net), exp, fame, rating, ratingChange, rewarded, ratedPair }.
 */
export async function settleBattle(id, outcome, { rounds = null, now = Date.now() } = {}) {
  return withTx(async (db) => {
    const claimed = await db.query(
      `UPDATE eco_battles SET status = 'done', winner = $2, rounds = $3, finished_at = NOW()
        WHERE id = $1 AND status = 'active' RETURNING *`,
      [id, outcome === "draw" ? null : (outcome === "p1" ? "p1" : "p2"), rounds],
    );
    const b = claimed.rows[0];
    if (!b) return null;

    const stake = num(b.stake);
    const pot = stake * 2;
    const tax = outcome === "draw" ? 0 : Math.floor(pot * BATTLE_TAX);
    if (tax) await db.query("UPDATE eco_battles SET tax = $2 WHERE id = $1", [id, tax]);

    const players = { p1: b.p1, p2: b.p2 };
    const result = { p1: { coins: 0 }, p2: { coins: 0 } };

    // Coins
    if (stake > 0) {
      if (outcome === "draw") {
        for (const side of ["p1", "p2"]) {
          await applyDelta(players[side], { coins: stake }, { reason: "battle_refund", source: "battle", meta: { battle: id }, db });
        }
      } else {
        const win = pot - tax;
        await applyDelta(players[outcome], { coins: win }, { reason: "battle_win", source: "battle", meta: { battle: id, tax }, db });
        result[outcome].coins = win - stake;
        result[outcome === "p1" ? "p2" : "p1"].coins = -stake;
      }
    }

    // Ratings only move for the first PAIR_LIMIT battles between the same two players per day.
    const ratedPair = (await pairBattlesToday(b.p1, b.p2, { now, db, excludeId: id })) < PAIR_LIMIT;
    const st = {};
    for (const side of ["p1", "p2"]) {
      await db.query("INSERT INTO eco_battle_stats (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [players[side]]);
      st[side] = (await db.query("SELECT * FROM eco_battle_stats WHERE user_id = $1 FOR UPDATE", [players[side]])).rows[0];
    }
    const score = { p1: outcome === "p1" ? 1 : outcome === "draw" ? 0.5 : 0, p2: outcome === "p2" ? 1 : outcome === "draw" ? 0.5 : 0 };
    for (const side of ["p1", "p2"]) {
      const other = side === "p1" ? "p2" : "p1";
      const row = st[side];
      const change = ratedPair ? ratingDelta(num(row.rating), num(st[other].rating), score[side]) : 0;
      const won = score[side] === 1, drew = score[side] === 0.5;
      const streak = won ? num(row.streak) + 1 : 0;
      await db.query(
        `UPDATE eco_battle_stats SET wins = wins + $2, losses = losses + $3, draws = draws + $4,
            streak = $5, best_streak = GREATEST(best_streak, $5), rating = rating + $6, last_battle_at = NOW()
          WHERE user_id = $1`,
        [players[side], won ? 1 : 0, !won && !drew ? 1 : 0, drew ? 1 : 0, streak, change],
      );
      result[side].ratingChange = change;
      result[side].rating = num(row.rating) + change;
      result[side].ratedPair = ratedPair;
    }

    // EXP and fame, within the daily cap
    for (const side of ["p1", "p2"]) {
      const kind = outcome === "draw" ? "draw"
        : stake > 0 ? (outcome === side ? "win" : "lose")
        : (outcome === side ? "friendlyWin" : "friendlyLose");
      const reward = REWARDS[kind];
      result[side].exp = 0; result[side].fame = 0; result[side].rewarded = false;
      if (!(await rewardCap(players[side], db, now))) continue;
      await applyDelta(players[side], { exp: reward.exp }, { reason: "battle_reward", source: "battle", meta: { battle: id }, db });
      if (reward.fame) await applyDelta(players[side], { fame: reward.fame }, { reason: "battle_fame", source: "battle", meta: { battle: id }, db });
      result[side].exp = reward.exp; result[side].fame = reward.fame; result[side].rewarded = true;
    }
    return { ...result, tax, stake, pot };
  });
}

/** Give both stakes back and close the battle. Resolves false if it was no longer active. */
export async function refundBattle(id) {
  return withTx(async (db) => {
    const r = await db.query("UPDATE eco_battles SET status = 'refunded', finished_at = NOW() WHERE id = $1 AND status = 'active' RETURNING *", [id]);
    const b = r.rows[0];
    if (!b) return false;
    const stake = num(b.stake);
    if (stake > 0) {
      for (const userId of [b.p1, b.p2]) await applyDelta(userId, { coins: stake }, { reason: "battle_refund", source: "battle", meta: { battle: id }, db });
    }
    return true;
  });
}

/** Refund battles stuck "active" for longer than a battle can last (e.g. the bot restarted mid-fight). */
export async function sweepStaleBattles({ olderThanMs = 10 * 60_000, now = Date.now() } = {}) {
  const r = await pool.query("SELECT id FROM eco_battles WHERE status = 'active' AND created_at < to_timestamp($1 / 1000.0)", [now - olderThanMs]);
  let refunded = 0;
  for (const { id } of r.rows) if (await refundBattle(id)) refunded++;
  return refunded;
}

/** Highest-rated dancers with at least a few battles under their belt. */
export async function topRatings(limit = 10, minBattles = 3) {
  const r = await pool.query(
    `SELECT user_id, wins, losses, draws, rating FROM eco_battle_stats
      WHERE wins + losses + draws >= $2 ORDER BY rating DESC, wins DESC, user_id LIMIT $1`,
    [limit, minBattles],
  );
  return r.rows.map((x) => ({ userId: x.user_id, wins: num(x.wins), losses: num(x.losses), draws: num(x.draws), rating: num(x.rating) }));
}
