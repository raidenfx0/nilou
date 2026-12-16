/**
 * Leaderboards. "This server" means members of this guild only (the old board read every user the
 * bot has ever seen, whatever server they were in). Weekly boards rank what was EARNED in the last
 * 7 days from the ledger, ignoring transfers and refunds.
 */
import { pool } from "../db/index.js";

const FIELDS = new Set(["coins", "theater_credits", "fame", "exp"]);
const num = (v) => Number(v) || 0;

/** Rows of { userId, value }, best first. `userIds` limits it to a set of members (a server). */
export async function board(field, { userIds = null, weekly = false, limit = 100, now = Date.now() } = {}) {
  if (!FIELDS.has(field)) throw new RangeError(`Unknown board ${field}`);
  if (userIds && !userIds.length) return [];

  if (!weekly) {
    const r = await pool.query(
      `SELECT user_id, ${field} AS value FROM economy_users
        WHERE ${field} > 0 AND ($1::text[] IS NULL OR user_id = ANY($1))
        ORDER BY ${field} DESC, user_id LIMIT $2`,
      [userIds, limit],
    );
    return r.rows.map((x) => ({ userId: x.user_id, value: num(x.value) }));
  }
  const r = await pool.query(
    `SELECT user_id, SUM(amount) AS value FROM eco_ledger
      WHERE currency = $1 AND amount > 0 AND created_at > to_timestamp($2 / 1000.0)
        AND reason NOT LIKE 'transfer%' AND reason NOT LIKE '%refund%'
        AND ($3::text[] IS NULL OR user_id = ANY($3))
      GROUP BY user_id HAVING SUM(amount) > 0
      ORDER BY value DESC, user_id LIMIT $4`,
    [field, now - 7 * 86_400_000, userIds, limit],
  );
  return r.rows.map((x) => ({ userId: x.user_id, value: num(x.value) }));
}
