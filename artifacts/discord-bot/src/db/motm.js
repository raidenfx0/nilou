/**
 * Member of the Month: database access.
 * Tables are created in db/index.js (ensureTables).
 */
import { pool } from "./index.js";
import { monthBounds } from "../utils/motmScore.js";

const num = (v) => Number(v) || 0;

// ─── Activity writes ─────────────────────────────────────────────────────────

/**
 * Add a batch of increments in one statement.
 * rows: [{ guildId, day, userId, channelId, messages, voiceMs }] with unique keys.
 */
export async function addActivityBatch(rows) {
  if (!rows.length) return;
  await pool.query(
    `INSERT INTO motm_activity (guild_id, day, user_id, channel_id, messages, voice_ms)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::int[], $6::bigint[])
     ON CONFLICT (guild_id, day, user_id, channel_id) DO UPDATE SET
       messages = motm_activity.messages + EXCLUDED.messages,
       voice_ms = motm_activity.voice_ms + EXCLUDED.voice_ms`,
    [
      rows.map((r) => r.guildId),
      rows.map((r) => r.day),
      rows.map((r) => r.userId),
      rows.map((r) => r.channelId),
      rows.map((r) => Math.round(r.messages || 0)),
      rows.map((r) => Math.round(r.voiceMs || 0)),
    ],
  );
}

// ─── Activity reads (all scoped to one UTC month) ────────────────────────────

/** Per-member totals for the month: the input to scoring and ranking. */
export async function getMonthTotalsByUser(guildId, month) {
  const { start, end } = monthBounds(month);
  const r = await pool.query(
    `SELECT user_id, SUM(messages)::bigint AS messages, SUM(voice_ms)::bigint AS voice_ms
       FROM motm_activity
      WHERE guild_id = $1 AND day >= $2 AND day < $3
      GROUP BY user_id`,
    [guildId, start, end],
  );
  return r.rows.map((x) => ({ userId: x.user_id, messages: num(x.messages), voiceMs: num(x.voice_ms) }));
}

export async function getGuildDaily(guildId, month) {
  const { start, end } = monthBounds(month);
  const r = await pool.query(
    `SELECT day, SUM(messages)::bigint AS messages, SUM(voice_ms)::bigint AS voice_ms,
            COUNT(DISTINCT user_id)::int AS members
       FROM motm_activity
      WHERE guild_id = $1 AND day >= $2 AND day < $3
      GROUP BY day ORDER BY day`,
    [guildId, start, end],
  );
  return r.rows.map((x) => ({ day: x.day, messages: num(x.messages), voiceMs: num(x.voice_ms), members: num(x.members) }));
}

export async function getGuildChannels(guildId, month, limit = 50) {
  const { start, end } = monthBounds(month);
  const r = await pool.query(
    `SELECT channel_id, SUM(messages)::bigint AS messages, SUM(voice_ms)::bigint AS voice_ms
       FROM motm_activity
      WHERE guild_id = $1 AND day >= $2 AND day < $3
      GROUP BY channel_id
      ORDER BY SUM(messages) DESC, SUM(voice_ms) DESC
      LIMIT $4`,
    [guildId, start, end, limit],
  );
  return r.rows.map((x) => ({ channelId: x.channel_id, messages: num(x.messages), voiceMs: num(x.voice_ms) }));
}

export async function getUserDaily(guildId, userId, month) {
  const { start, end } = monthBounds(month);
  const r = await pool.query(
    `SELECT day, SUM(messages)::bigint AS messages, SUM(voice_ms)::bigint AS voice_ms
       FROM motm_activity
      WHERE guild_id = $1 AND user_id = $2 AND day >= $3 AND day < $4
      GROUP BY day ORDER BY day`,
    [guildId, userId, start, end],
  );
  return r.rows.map((x) => ({ day: x.day, messages: num(x.messages), voiceMs: num(x.voice_ms) }));
}

export async function getUserChannels(guildId, userId, month, limit = 15) {
  const { start, end } = monthBounds(month);
  const r = await pool.query(
    `SELECT channel_id, SUM(messages)::bigint AS messages, SUM(voice_ms)::bigint AS voice_ms
       FROM motm_activity
      WHERE guild_id = $1 AND user_id = $2 AND day >= $3 AND day < $4
      GROUP BY channel_id
      ORDER BY SUM(messages) DESC, SUM(voice_ms) DESC
      LIMIT $5`,
    [guildId, userId, start, end, limit],
  );
  return r.rows.map((x) => ({ channelId: x.channel_id, messages: num(x.messages), voiceMs: num(x.voice_ms) }));
}

/** Months that have any data, newest first. */
export async function getActivityMonths(guildId, limit = 24) {
  const r = await pool.query(
    `SELECT DISTINCT substr(day, 1, 7) AS month FROM motm_activity
      WHERE guild_id = $1 ORDER BY month DESC LIMIT $2`,
    [guildId, limit],
  );
  return r.rows.map((x) => x.month);
}

// ─── Config ──────────────────────────────────────────────────────────────────

export async function getMotmConfig(guildId) {
  const r = await pool.query("SELECT * FROM motm_config WHERE guild_id = $1", [guildId]);
  return r.rows[0] || null;
}

export async function listEnabledMotmConfigs() {
  const r = await pool.query(
    "SELECT * FROM motm_config WHERE enabled = TRUE AND role_id IS NOT NULL AND channel_id IS NOT NULL",
  );
  return r.rows;
}

/**
 * Create or update a server's settings. `firstAwardBaseline` (a "YYYY-MM" key) is
 * only used when the row is brand new: it marks that month as already handled so
 * a server that sets this up mid-month isn't awarded for a month with no data.
 */
export async function upsertMotmConfig(guildId, { roleId, blacklistRoleId = null, channelId, enabled = true }, firstAwardBaseline = null) {
  const r = await pool.query(
    `INSERT INTO motm_config (guild_id, role_id, blacklist_role_id, channel_id, enabled, last_awarded_month, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (guild_id) DO UPDATE SET
       role_id = EXCLUDED.role_id,
       blacklist_role_id = EXCLUDED.blacklist_role_id,
       channel_id = EXCLUDED.channel_id,
       enabled = EXCLUDED.enabled,
       updated_at = NOW()
     RETURNING *`,
    [guildId, roleId, blacklistRoleId, channelId, enabled, firstAwardBaseline],
  );
  return r.rows[0];
}

export async function setCurrentWinner(guildId, userId) {
  await pool.query("UPDATE motm_config SET current_winner_id = $2 WHERE guild_id = $1", [guildId, userId]);
}

/**
 * Atomically mark `month` as awarded. Returns the previous value inside an object
 * when this caller won the claim, or null if it was already claimed. This is what
 * stops a restart, a slow deploy overlap, or two timers from awarding twice.
 */
export async function claimAward(guildId, month) {
  const r = await pool.query(
    `UPDATE motm_config c SET last_awarded_month = $2
       FROM (SELECT last_awarded_month FROM motm_config WHERE guild_id = $1 FOR UPDATE) old
      WHERE c.guild_id = $1 AND c.last_awarded_month IS DISTINCT FROM $2
      RETURNING old.last_awarded_month AS previous`,
    [guildId, month],
  );
  return r.rows[0] ? { previous: r.rows[0].previous } : null;
}

/** Undo a claim when the award could not be completed, so it is retried. */
export async function releaseAward(guildId, month, previous) {
  await pool.query(
    "UPDATE motm_config SET last_awarded_month = $3 WHERE guild_id = $1 AND last_awarded_month = $2",
    [guildId, month, previous ?? null],
  );
}

// ─── History ─────────────────────────────────────────────────────────────────

export async function addMotmHistory(guildId, { month, userId, roleId, points, messages, voiceMs, kind = "auto" }) {
  await pool.query(
    `INSERT INTO motm_history (guild_id, month, user_id, role_id, points, messages, voice_ms, kind)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [guildId, month, userId, roleId, Math.round(points * 100) / 100, Math.round(messages), Math.round(voiceMs), kind],
  );
}

export async function getMotmHistory(guildId, limit = 24) {
  const r = await pool.query(
    "SELECT * FROM motm_history WHERE guild_id = $1 ORDER BY awarded_at DESC, id DESC LIMIT $2",
    [guildId, limit],
  );
  return r.rows.map((x) => ({
    id: x.id,
    month: x.month,
    userId: x.user_id,
    roleId: x.role_id,
    points: Number(x.points),
    messages: num(x.messages),
    voiceMs: num(x.voice_ms),
    kind: x.kind,
    awardedAt: x.awarded_at,
  }));
}
