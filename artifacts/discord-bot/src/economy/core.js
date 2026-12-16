/**
 * Economy core: every balance change goes through here.
 *
 * Why it exists: the old commands read a balance, did maths in JavaScript and wrote the whole
 * number back, so two commands at once overwrote each other and a double-fire could pay twice.
 * Here each change is ONE SQL statement that checks and updates in a single step (it refuses to go
 * below zero), writes its ledger rows in the same statement, and cooldowns are claimed with a
 * conditional UPDATE so only one of two simultaneous claims can succeed.
 */
import { pool } from "../db/index.js";
import { levelFromExp, rankForLevel } from "./progress.js";

export const CURRENCIES = ["coins", "theater_credits", "fame", "exp"];
const COOLDOWN_FIELDS = new Set(["last_perform", "last_work", "last_daily"]);

const num = (v) => Number(v) || 0;
const normalise = (row) => row && ({
  ...row,
  coins: num(row.coins), theater_credits: num(row.theater_credits), fame: num(row.fame), exp: num(row.exp),
  level: num(row.level) || 1,
});

/** Run `fn(client)` inside a transaction (BEGIN/COMMIT, ROLLBACK on error). */
export async function withTx(fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function ensureUser(userId, db = pool) {
  await db.query("INSERT INTO economy_users (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
}

export async function getAccount(userId, db = pool) {
  await ensureUser(userId, db);
  const r = await db.query("SELECT * FROM economy_users WHERE user_id = $1", [userId]);
  return normalise(r.rows[0]);
}

// ─── balance changes ─────────────────────────────────────────────────────────

const APPLY_SQL = `
  WITH upd AS (
    UPDATE economy_users SET
      coins = COALESCE(coins, 0) + $2,
      theater_credits = COALESCE(theater_credits, 0) + $3,
      fame = COALESCE(fame, 0) + $4,
      exp = COALESCE(exp, 0) + $5
    WHERE user_id = $1
      AND COALESCE(coins, 0) + $2 >= 0
      AND COALESCE(theater_credits, 0) + $3 >= 0
    RETURNING user_id, coins, theater_credits, fame, exp, level, rank
  ), led AS (
    INSERT INTO eco_ledger (user_id, currency, amount, balance_after, reason, source, meta)
    SELECT upd.user_id, v.cur, v.amt, v.bal, $6::varchar, $7::varchar, $8::jsonb
      FROM upd CROSS JOIN LATERAL (VALUES
        ('coins', $2::bigint, upd.coins),
        ('theater_credits', $3::bigint, upd.theater_credits),
        ('fame', $4::bigint, upd.fame),
        ('exp', $5::bigint, upd.exp)
      ) AS v(cur, amt, bal)
     WHERE v.amt <> 0
  )
  SELECT * FROM upd`;

/**
 * Add (or, with negative numbers, spend) any mix of coins / theater_credits / fame / exp in one
 * atomic step. Resolves with { account, delta, levelUp } or null when it would take coins or
 * credits below zero (nothing changes in that case). Fame and EXP can only go up.
 */
export async function applyDelta(userId, delta, { reason, source = null, meta = null, db = pool } = {}) {
  if (!reason) throw new TypeError("applyDelta needs a reason (it goes in the ledger)");
  const d = {};
  for (const c of CURRENCIES) {
    const v = Math.trunc(Number(delta?.[c] ?? 0));
    if (!Number.isFinite(v)) throw new RangeError(`Bad ${c} amount`);
    d[c] = v;
  }
  if (d.fame < 0 || d.exp < 0) throw new RangeError("Fame and EXP can't be taken away");

  await ensureUser(userId, db);
  if (CURRENCIES.every((c) => d[c] === 0)) return { account: await getAccount(userId, db), delta: d, levelUp: null };

  const r = await db.query(APPLY_SQL, [userId, d.coins, d.theater_credits, d.fame, d.exp, reason, source, meta ? JSON.stringify(meta) : null]);
  if (!r.rows[0]) return null;
  let account = normalise(r.rows[0]);

  // Level and rank are derived from EXP; keep the stored columns in step (idempotent, so no race).
  let levelUp = null;
  const level = levelFromExp(account.exp);
  const rank = rankForLevel(level);
  if (d.exp > 0) {
    const before = levelFromExp(account.exp - d.exp);
    if (level > before) levelUp = { from: before, to: level, rank };
  }
  if (account.level !== level || account.rank !== rank) {
    await db.query("UPDATE economy_users SET level = $2, rank = $3 WHERE user_id = $1", [userId, level, rank]);
    account = { ...account, level, rank };
  }
  return { account, delta: d, levelUp };
}

/** Take coins (or credits) if the player has them. Resolves with the result of applyDelta, or null. */
export const spend = (userId, currency, amount, opts) => {
  if (!["coins", "theater_credits"].includes(currency)) throw new RangeError("Only coins and credits can be spent");
  if (!(amount > 0)) throw new RangeError("Spend a positive amount");
  return applyDelta(userId, { [currency]: -Math.trunc(amount) }, opts);
};

/**
 * Move coins between players in a transaction: the sender's debit is guarded, `taxRate` of it is
 * burned, and the receiver gets the rest. Resolves with { sent, received, tax } or null if the
 * sender can't afford it.
 */
export async function transfer(fromId, toId, amount, { taxRate = 0, reason = "transfer" } = {}) {
  const sent = Math.trunc(amount);
  if (!(sent > 0)) throw new RangeError("Transfer a positive amount");
  const tax = Math.floor(sent * taxRate);
  const received = sent - tax;
  return withTx(async (db) => {
    const out = await applyDelta(fromId, { coins: -sent }, { reason: `${reason}_out`, source: "transfer", meta: { to: toId, tax }, db });
    if (!out) return null;
    await applyDelta(toId, { coins: received }, { reason: `${reason}_in`, source: "transfer", meta: { from: fromId }, db });
    return { sent, received, tax };
  });
}

// ─── cooldowns ───────────────────────────────────────────────────────────────

/**
 * Claim a column cooldown (last_perform / last_work / last_daily). Only one of several simultaneous
 * callers gets { ok: true }; the others get { ok: false, remainingMs }.
 */
export async function claimCooldown(userId, field, cooldownMs, { now = Date.now(), db = pool } = {}) {
  if (!COOLDOWN_FIELDS.has(field)) throw new RangeError(`Unknown cooldown ${field}`);
  await ensureUser(userId, db);
  const r = await db.query(
    `UPDATE economy_users SET ${field} = $2::bigint WHERE user_id = $1 AND COALESCE(${field}, 0) <= $2::bigint - $3::bigint RETURNING ${field}`,
    [userId, now, cooldownMs],
  );
  if (r.rows[0]) return { ok: true, remainingMs: 0 };
  const cur = await db.query(`SELECT COALESCE(${field}, 0) AS last FROM economy_users WHERE user_id = $1`, [userId]);
  return { ok: false, remainingMs: Math.max(0, num(cur.rows[0]?.last) + cooldownMs - now) };
}

/** The daily claim: cooldown + streak in one statement, so a double-fire can't pay twice. */
export async function claimDaily(userId, { now = Date.now(), cooldownMs = 86_400_000, graceMs = 172_800_000, db = pool } = {}) {
  await ensureUser(userId, db);
  const r = await db.query(
    `UPDATE economy_users SET
       daily_streak = CASE WHEN COALESCE(last_daily, 0) > 0 AND $2::bigint - last_daily < $4::bigint
                           THEN COALESCE(daily_streak, 0) + 1 ELSE 1 END,
       last_daily = $2::bigint
     WHERE user_id = $1 AND COALESCE(last_daily, 0) <= $2::bigint - $3::bigint
     RETURNING daily_streak`,
    [userId, now, cooldownMs, graceMs],
  );
  if (r.rows[0]) return { ok: true, streak: num(r.rows[0].daily_streak), remainingMs: 0 };
  const cur = await db.query("SELECT COALESCE(last_daily, 0) AS last FROM economy_users WHERE user_id = $1", [userId]);
  return { ok: false, streak: 0, remainingMs: Math.max(0, num(cur.rows[0]?.last) + cooldownMs - now) };
}

/** A named cooldown that has no column (gambling, battles...). Same single-winner guarantee. */
export async function claimKeyCooldown(userId, key, cooldownMs, { now = Date.now(), db = pool } = {}) {
  const r = await db.query(
    `INSERT INTO eco_cooldowns (user_id, key, until) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, key) DO UPDATE SET until = EXCLUDED.until WHERE eco_cooldowns.until <= $4
     RETURNING until`,
    [userId, key, now + cooldownMs, now],
  );
  if (r.rows[0]) return { ok: true, remainingMs: 0 };
  const cur = await db.query("SELECT until FROM eco_cooldowns WHERE user_id = $1 AND key = $2", [userId, key]);
  return { ok: false, remainingMs: Math.max(0, num(cur.rows[0]?.until) - now) };
}

/** How long a named cooldown has left, without claiming it. */
export async function peekKeyCooldown(userId, key, { now = Date.now(), db = pool } = {}) {
  const r = await db.query("SELECT until FROM eco_cooldowns WHERE user_id = $1 AND key = $2", [userId, key]);
  return Math.max(0, num(r.rows[0]?.until) - now);
}

/** Lock a named cooldown until an exact time. It can only be moved later, never earlier. */
export async function lockKeyUntil(userId, key, untilMs, db = pool) {
  await db.query(
    `INSERT INTO eco_cooldowns (user_id, key, until) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, key) DO UPDATE SET until = GREATEST(eco_cooldowns.until, EXCLUDED.until)`,
    [userId, key, untilMs],
  );
}

/** Give a key cooldown back (e.g. the action was refused after claiming it). */
export async function releaseKeyCooldown(userId, key, db = pool) {
  await db.query("DELETE FROM eco_cooldowns WHERE user_id = $1 AND key = $2", [userId, key]);
}

// ─── inventory & equipment ───────────────────────────────────────────────────

export async function addItem(userId, itemId, qty = 1, db = pool) {
  await ensureUser(userId, db);
  await db.query(
    `INSERT INTO eco_inventory (user_id, item_id, qty) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, item_id) DO UPDATE SET qty = eco_inventory.qty + EXCLUDED.qty`,
    [userId, itemId, qty],
  );
}

/** Take items if the player has enough. Resolves with true/false; never goes below zero. */
export async function removeItem(userId, itemId, qty = 1, db = pool) {
  const r = await db.query(
    "UPDATE eco_inventory SET qty = qty - $3 WHERE user_id = $1 AND item_id = $2 AND qty >= $3 RETURNING qty",
    [userId, itemId, qty],
  );
  if (!r.rows[0]) return false;
  if (num(r.rows[0].qty) === 0) await db.query("DELETE FROM eco_inventory WHERE user_id = $1 AND item_id = $2 AND qty = 0", [userId, itemId]);
  return true;
}

/** { item_id: qty } */
export async function getInventory(userId, db = pool) {
  const r = await db.query("SELECT item_id, qty FROM eco_inventory WHERE user_id = $1 AND qty > 0", [userId]);
  return Object.fromEntries(r.rows.map((x) => [x.item_id, num(x.qty)]));
}

export async function countItem(userId, itemId, db = pool) {
  const r = await db.query("SELECT qty FROM eco_inventory WHERE user_id = $1 AND item_id = $2", [userId, itemId]);
  return num(r.rows[0]?.qty);
}

/** { head: "lotus_circlet", ... } */
export async function getEquipment(userId, db = pool) {
  const r = await db.query("SELECT slot, item_id FROM eco_equipment WHERE user_id = $1", [userId]);
  return Object.fromEntries(r.rows.map((x) => [x.slot, x.item_id]));
}

/** Equip an item the player actually owns. Resolves with false if they don't. */
export async function equipItem(userId, slot, itemId, db = pool) {
  const r = await db.query(
    `INSERT INTO eco_equipment (user_id, slot, item_id)
     SELECT $1::varchar, $2::varchar, $3::varchar
      WHERE EXISTS (SELECT 1 FROM eco_inventory WHERE user_id = $1::varchar AND item_id = $3::varchar AND qty >= 1)
     ON CONFLICT (user_id, slot) DO UPDATE SET item_id = EXCLUDED.item_id
     RETURNING item_id`,
    [userId, slot, itemId],
  );
  return Boolean(r.rows[0]);
}

export async function unequipSlot(userId, slot, db = pool) {
  const r = await db.query("DELETE FROM eco_equipment WHERE user_id = $1 AND slot = $2 RETURNING item_id", [userId, slot]);
  return Boolean(r.rows[0]);
}

// ─── buffs (from consumables) ────────────────────────────────────────────────

/** Start (or refresh) a buff. `durationMs` sets an expiry, `charges` a number of uses; either or both. */
export async function activateBuff(userId, buffId, { durationMs = null, charges = null, now = Date.now() } = {}, db = pool) {
  await ensureUser(userId, db);
  await db.query(
    `INSERT INTO eco_buffs (user_id, buff_id, expires_at, charges) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, buff_id) DO UPDATE SET
       expires_at = EXCLUDED.expires_at,
       charges = CASE WHEN EXCLUDED.charges IS NULL THEN NULL
                      WHEN eco_buffs.charges IS NULL THEN EXCLUDED.charges
                      ELSE eco_buffs.charges + EXCLUDED.charges END`,
    [userId, buffId, durationMs ? now + durationMs : null, charges],
  );
}

/** Buffs that are still running: { buff_id: { expiresAt, charges } } */
export async function getActiveBuffs(userId, { now = Date.now(), db = pool } = {}) {
  const r = await db.query(
    `SELECT buff_id, expires_at, charges FROM eco_buffs
      WHERE user_id = $1 AND (expires_at IS NULL OR expires_at > $2) AND (charges IS NULL OR charges > 0)`,
    [userId, now],
  );
  return Object.fromEntries(r.rows.map((x) => [x.buff_id, { expiresAt: x.expires_at === null ? null : num(x.expires_at), charges: x.charges === null ? null : num(x.charges) }]));
}

/** Use one charge of a charge-based buff. Resolves with true if there was one to use. */
export async function consumeCharge(userId, buffId, { now = Date.now(), db = pool } = {}) {
  const r = await db.query(
    `UPDATE eco_buffs SET charges = charges - 1
      WHERE user_id = $1 AND buff_id = $2 AND charges > 0 AND (expires_at IS NULL OR expires_at > $3)
      RETURNING charges`,
    [userId, buffId, now],
  );
  if (!r.rows[0]) return false;
  if (num(r.rows[0].charges) === 0) await db.query("DELETE FROM eco_buffs WHERE user_id = $1 AND buff_id = $2 AND charges = 0", [userId, buffId]);
  return true;
}

/**
 * Keep the ledger from growing without bound. Chat XP writes the most rows by far, so it is kept for
 * a shorter time (still longer than the 7 days the weekly boards look at); everything else is kept
 * for six months for audits and rollbacks.
 */
export async function pruneLedger({ chatDays = 14, otherDays = 180, db = pool } = {}) {
  const chat = await db.query("DELETE FROM eco_ledger WHERE reason = 'chat' AND created_at < NOW() - make_interval(days => $1)", [chatDays]);
  const other = await db.query("DELETE FROM eco_ledger WHERE reason <> 'chat' AND created_at < NOW() - make_interval(days => $1)", [otherDays]);
  return { chat: chat.rowCount, other: other.rowCount };
}

// ─── ledger queries (caps, audits) ───────────────────────────────────────────

/** Sum of ledger amounts for a user, optionally limited to one currency / reason prefix / time window. */
export async function ledgerSum(userId, { currency = "coins", reasonPrefix = null, sinceMs = 0, sign = 0, db = pool } = {}) {
  const r = await db.query(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM eco_ledger
      WHERE user_id = $1 AND currency = $2
        AND ($3::text IS NULL OR reason LIKE $3 || '%')
        AND created_at > to_timestamp($4 / 1000.0)
        AND ($5 = 0 OR ($5 > 0 AND amount > 0) OR ($5 < 0 AND amount < 0))`,
    [userId, currency, reasonPrefix, sinceMs, sign],
  );
  return num(r.rows[0].total);
}

export async function ledgerCount(userId, { reason, sinceMs = 0, db = pool } = {}) {
  const r = await db.query(
    "SELECT COUNT(*)::int AS n FROM eco_ledger WHERE user_id = $1 AND reason = $2 AND created_at > to_timestamp($3 / 1000.0)",
    [userId, reason, sinceMs],
  );
  return num(r.rows[0].n);
}
