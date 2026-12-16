import pg from "pg";
import { ensureEconomySchema } from "../economy/schema.js";
const { Pool } = pg;
const MAX_AFK_AGE_MS = 30 * 86400000;

const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
export { pool };

// ─── Guild Settings ───────────────────────────────────────────────────────────
export async function getGuildSettings(guildId) {
  const r = await pool.query("SELECT * FROM guild_settings WHERE guild_id = $1", [guildId]);
  return r.rows[0] || null;
}

export async function upsertGuildSettings(guildId, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const setClauses = keys.map((k, i) => `${k} = $${i + 2}`).join(", ");
  const vals = [guildId, ...keys.map(k => fields[k])];
  await pool.query(
    `INSERT INTO guild_settings (guild_id, ${keys.join(", ")}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")})
     ON CONFLICT (guild_id) DO UPDATE SET ${setClauses}, updated_at = NOW()`,
    vals
  );
}

export async function getAllGuildSettings() {
  const r = await pool.query("SELECT * FROM guild_settings");
  return r.rows;
}

// ─── AFK ─────────────────────────────────────────────────────────────────────────────────
export async function setAfk(guildId, userId, reason, since) {
  await pool.query(
    `INSERT INTO afk_users (guild_id, user_id, reason, since) VALUES ($1,$2,$3,$4)
     ON CONFLICT (guild_id, user_id) DO UPDATE SET reason=$3, since=$4`,
    [guildId, userId, reason, since]
  );
}
export async function clearAfk(guildId, userId) {
  await pool.query("DELETE FROM afk_users WHERE guild_id=$1 AND user_id=$2", [guildId, userId]);
}
export async function getAllAfk() {
  const r = await pool.query("SELECT * FROM afk_users");
  return r.rows;
}

// ─── ModMail ─────────────────────────────────────────────────────────────────
export async function upsertModmailConfig(config) {
  await pool.query(
    `INSERT INTO modmail_config (guild_id, category_id, log_channel_id, staff_role_id, enabled, ui_config)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)
     ON CONFLICT (guild_id) DO UPDATE SET
       category_id=$2, log_channel_id=$3, staff_role_id=$4, enabled=$5,
       ui_config=$6::jsonb, updated_at=NOW()`,
    [
      config.guildId,
      config.categoryId,
      config.logChannelId,
      config.staffRoleId,
      config.enabled !== false,
      JSON.stringify(config.uiConfig || {}),
    ],
  );
}

export async function getAllModmailConfigs() {
  const result = await pool.query("SELECT * FROM modmail_config");
  return result.rows;
}

export async function createModmailTicket(ticket) {
  await pool.query(
    `INSERT INTO modmail_tickets
       (channel_id, guild_id, user_id, username, category_key, category_name, opened_at, open)
     VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE)
     ON CONFLICT (channel_id) DO UPDATE SET
       username=$4, category_key=$5, category_name=$6, opened_at=$7, open=TRUE`,
    [ticket.channelId, ticket.guildId, ticket.userId, ticket.username,
      ticket.categoryKey, ticket.categoryName, ticket.openedAt],
  );
}

export async function updateModmailTicketCategory(channelId, categoryKey, categoryName) {
  await pool.query(
    "UPDATE modmail_tickets SET category_key=$2, category_name=$3 WHERE channel_id=$1 AND open=TRUE",
    [channelId, categoryKey, categoryName],
  );
}

export async function closeModmailTicket(channelId) {
  await pool.query(
    "UPDATE modmail_tickets SET open=FALSE WHERE channel_id=$1",
    [channelId],
  );
}

export async function setModmailTicketTranscript(channelId, transcriptChannelId, transcriptMessageId) {
  await pool.query(
    "UPDATE modmail_tickets SET transcript_channel_id=$2, transcript_message_id=$3 WHERE channel_id=$1",
    [channelId, transcriptChannelId, transcriptMessageId],
  );
}

export async function deleteModmailTicketDb(channelId) {
  await pool.query("DELETE FROM modmail_tickets WHERE channel_id=$1", [channelId]);
}

export async function getOpenModmailTickets() {
  const result = await pool.query("SELECT * FROM modmail_tickets WHERE open=TRUE");
  return result.rows;
}

export async function getAllModmailTickets() {
  const result = await pool.query("SELECT * FROM modmail_tickets");
  return result.rows;
}

// ─── Sticky Messages ───────────────────────────────────────────────────────────────
export async function upsertSticky(guildId, channelId, data) {
  const { title, content, color, sticky_type } = data;
  await pool.query(
    `INSERT INTO sticky_messages (guild_id, channel_id, title, content, color, sticky_type)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (guild_id, channel_id) DO UPDATE SET title=$3, content=$4, color=$5, sticky_type=$6`,
    [guildId, channelId, title || null, content, color || 15228247, sticky_type || "embed"]
  );
}
export async function updateStickyLastMessage(guildId, channelId, messageId) {
  await pool.query(
    "UPDATE sticky_messages SET last_message_id=$3 WHERE guild_id=$1 AND channel_id=$2",
    [guildId, channelId, messageId]
  );
}
export async function deleteSticky(guildId, channelId) {
  await pool.query("DELETE FROM sticky_messages WHERE guild_id=$1 AND channel_id=$2", [guildId, channelId]);
}
export async function getAllSticky() {
  const r = await pool.query("SELECT * FROM sticky_messages");
  return r.rows;
}

// ─── Tickets ─────────────────────────────────────────────────────────────────────────────────
export async function upsertTicket(ticket) {
  await pool.query(
    `INSERT INTO tickets (id, channel_id, guild_id, user_id, type, reason, open, opened_at, members)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (id) DO UPDATE SET open=$7, members=$9`,
    [ticket.id, ticket.channelId, ticket.guildId, ticket.userId,
     ticket.type, ticket.reason, ticket.open, ticket.openedAt,
     JSON.stringify(ticket.members)]
  );
}
export async function closeTicketDb(ticketId) {
  await pool.query("UPDATE tickets SET open=false WHERE id=$1", [ticketId]);
}
export async function setTicketTranscript(ticketId, transcriptChannelId, transcriptMessageId) {
  await pool.query(
    "UPDATE tickets SET transcript_channel_id=$2, transcript_message_id=$3 WHERE id=$1",
    [ticketId, transcriptChannelId, transcriptMessageId],
  );
}
export async function deleteTicketDb(ticketId) {
  await pool.query("DELETE FROM tickets WHERE id=$1", [ticketId]);
}
export async function getAllTickets() {
  const r = await pool.query("SELECT * FROM tickets");
  return r.rows;
}

// ─── Giveaways ─────────────────────────────────────────────────────────────────────────────────
export async function upsertGiveaway(g) {
  await pool.query(
    `INSERT INTO giveaways
       (message_id, prize, winner_count, end_time, host_id, guild_id, channel_id,
        ended, winners, entrants, config, entry_weights)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (message_id) DO UPDATE SET
       ended=$8, winners=$9, entrants=$10, config=$11, entry_weights=$12`,
    [g.messageId, g.prize, g.winnerCount, g.endTime, g.hostId, g.guildId,
     g.channelId, g.ended, JSON.stringify(g.winners||[]),
     JSON.stringify([...(g.entrants||[])]), JSON.stringify({
       roleBonus: g.roleBonus || {},
       minDays: g.minDays || 0,
       requiredRoleId: g.requiredRoleId || null,
       bypassRoleId: g.bypassRoleId || null,
       excludedRoleId: g.excludedRoleId || null,
       minLevel: g.minLevel || 0,
       dailyMessages: g.dailyMessages || 0,
       monthlyMessages: g.monthlyMessages || 0,
     }), JSON.stringify(g.entryWeights || {})]
  );
}
export async function getAllGiveaways() {
  const r = await pool.query("SELECT * FROM giveaways");
  return r.rows;
}

// ─── User Activity ───────────────────────────────────────────────────────────────────
export async function upsertUserActivity(guildId, userId, timestamp, dailyMessages = 1, monthlyMessages = 1, dayKey = null, monthKey = null) {
  await pool.query(
    `INSERT INTO user_activity
       (guild_id, user_id, last_active, message_count, daily_message_count,
        monthly_message_count, activity_day, activity_month)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (guild_id, user_id) DO UPDATE SET
       last_active = EXCLUDED.last_active,
       message_count = user_activity.message_count + EXCLUDED.message_count,
       daily_message_count = CASE
         WHEN user_activity.activity_day = EXCLUDED.activity_day
           THEN user_activity.daily_message_count + EXCLUDED.daily_message_count
         ELSE EXCLUDED.daily_message_count
       END,
       monthly_message_count = CASE
         WHEN user_activity.activity_month = EXCLUDED.activity_month
           THEN user_activity.monthly_message_count + EXCLUDED.monthly_message_count
         ELSE EXCLUDED.monthly_message_count
       END,
       activity_day = EXCLUDED.activity_day,
       activity_month = EXCLUDED.activity_month`,
    [guildId, userId, timestamp, dailyMessages, dailyMessages, monthlyMessages,
      dayKey || new Date(timestamp).toISOString().slice(0, 10),
      monthKey || new Date(timestamp).toISOString().slice(0, 7)]
  );
}
export async function getUserActivity(guildId, userId, since) {
  const r = await pool.query(
    `SELECT * FROM user_activity WHERE guild_id = $1 AND user_id = $2 AND last_active >= $3`,
    [guildId, userId, since]
  );
  return r.rows[0] || null;
}
export async function getUserActivityCounts(guildId, userId) {
  const r = await pool.query(
    "SELECT * FROM user_activity WHERE guild_id=$1 AND user_id=$2",
    [guildId, userId]
  );
  const row = r.rows[0];
  if (!row) return null;
  const now = new Date();
  const dayKey = now.toISOString().slice(0, 10);
  const monthKey = now.toISOString().slice(0, 7);
  return {
    ...row,
    daily_message_count: row.activity_day === dayKey ? Number(row.daily_message_count || 0) : 0,
    monthly_message_count: row.activity_month === monthKey ? Number(row.monthly_message_count || 0) : 0,
  };
}

// ─── Music Plays ───────────────────────────────────────────────────────────────────
export async function recordMusicPlay(userId, guildId, trackTitle, trackUri, artist, duration) {
  await pool.query(
    `INSERT INTO music_plays (user_id, guild_id, track_title, track_uri, artist, duration, played_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
    [userId, guildId, trackTitle, trackUri, artist, duration]
  );
}
export async function getUserPlayStats(userId, guildId, limit = 50) {
  const total = await pool.query(
    `SELECT COUNT(*) as total FROM music_plays WHERE user_id = $1 AND guild_id = $2`,
    [userId, guildId]
  );
  const top = await pool.query(
    `SELECT track_title, artist, COUNT(*) as plays, MAX(played_at) as last_played
     FROM music_plays WHERE user_id = $1 AND guild_id = $2
     GROUP BY track_title, artist ORDER BY plays DESC, last_played DESC LIMIT $3`,
    [userId, guildId, limit]
  );
  return { total: parseInt(total.rows[0].total, 10), top: top.rows };
}
export async function getGuildPlayStats(guildId, limit = 50) {
  const total = await pool.query(
    `SELECT COUNT(*) as total FROM music_plays WHERE guild_id = $1`,
    [guildId]
  );
  const top = await pool.query(
    `SELECT track_title, artist, COUNT(*) as plays, COUNT(DISTINCT user_id) as unique_listeners
     FROM music_plays WHERE guild_id = $1
     GROUP BY track_title, artist ORDER BY plays DESC LIMIT $2`,
    [guildId, limit]
  );
  return { total: parseInt(total.rows[0].total, 10), top: top.rows };
}

// ─── Triggers ─────────────────────────────────────────────────────────────────────────────────
export async function upsertTrigger(guildId, phrase, response, exact) {
  await pool.query(
    `INSERT INTO triggers (guild_id, phrase, response, exact) VALUES ($1,$2,$3,$4)
     ON CONFLICT (guild_id, phrase) DO UPDATE SET response=$3, exact=$4`,
    [guildId, phrase, response, exact]
  );
}
export async function deleteTrigger(guildId, phrase) {
  await pool.query("DELETE FROM triggers WHERE guild_id=$1 AND phrase=$2", [guildId, phrase]);
}
export async function getAllTriggers() {
  const r = await pool.query("SELECT * FROM triggers");
  return r.rows;
}

// ─── Countdowns ─────────────────────────────────────────────────────────────────────────────────
export async function upsertCountdown(guildId, data) {
  await pool.query(
    `INSERT INTO countdowns (guild_id, name, unix_ts, description, pinned_channel_id, pinned_message_id)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (guild_id) DO UPDATE SET name=$2, unix_ts=$3, description=$4, pinned_channel_id=$5, pinned_message_id=$6`,
    [guildId, data.name, data.unixTs, data.description||null, data.pinnedChannelId||null, data.pinnedMessageId||null]
  );
}
export async function getAllCountdowns() {
  const r = await pool.query("SELECT * FROM countdowns");
  return r.rows;
}

// ─── Warnings ───────────────────────────────────────────────────────────────────────────────────────
export async function addWarning(guildId, userId, moderatorId, reason, points = 1) {
  const r = await pool.query(
    "INSERT INTO warnings (guild_id, user_id, moderator_id, reason, points) VALUES ($1,$2,$3,$4,$5) RETURNING *",
    [guildId, userId, moderatorId, reason, points]
  );
  return r.rows[0];
}
export async function getWarnings(guildId, userId) {
  const r = await pool.query(
    "SELECT * FROM warnings WHERE guild_id=$1 AND user_id=$2 AND active=true ORDER BY created_at DESC",
    [guildId, userId]
  );
  return r.rows;
}
export async function getTotalWarnPoints(guildId, userId) {
  const r = await pool.query(
    "SELECT COALESCE(SUM(points),0) AS total FROM warnings WHERE guild_id=$1 AND user_id=$2 AND active=true",
    [guildId, userId]
  );
  return parseInt(r.rows[0].total);
}
export async function clearWarnings(guildId, userId) {
  await pool.query("UPDATE warnings SET active=false WHERE guild_id=$1 AND user_id=$2", [guildId, userId]);
}
export async function removeWarning(warnId) {
  await pool.query("UPDATE warnings SET active=false WHERE id=$1", [warnId]);
}
export async function getAllWarnings(guildId) {
  const r = await pool.query(
    "SELECT * FROM warnings WHERE guild_id=$1 AND active=true ORDER BY created_at DESC",
    [guildId]
  );
  return r.rows;
}

// ─── Economy (user-wide, cross-server) ─────────────────────────────────────────────────────────
export async function getEconomy(userId) {
  const r = await pool.query("SELECT * FROM economy_users WHERE user_id=$1", [userId]);
  if (r.rows[0]) return r.rows[0];
  await pool.query(
    "INSERT INTO economy_users (user_id) VALUES ($1) ON CONFLICT DO NOTHING",
    [userId]
  );
  return {
    user_id: userId,
    coins: 0, theater_credits: 0, fame: 0, exp: 0, level: 1, rank: "Stagehand",
    last_perform: 0, last_work: 0, last_daily: 0, daily_streak: 0, inventory: "[]",
  };
}
export async function updateEconomy(userId, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const setClauses = keys.map((k, i) => `${k} = $${i + 2}`).join(", ");
  await pool.query(
    `INSERT INTO economy_users (user_id, ${keys.join(", ")})
     VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")})
     ON CONFLICT (user_id) DO UPDATE SET ${setClauses}`,
    [userId, ...keys.map(k => fields[k])]
  );
}
export async function getLeaderboard(field = "coins", limit = 10) {
  const ALLOWED = ["coins", "theater_credits", "fame", "exp", "level"];
  if (!ALLOWED.includes(field)) field = "coins";
  const r = await pool.query(
    `SELECT * FROM economy_users ORDER BY ${field} DESC LIMIT $1`,
    [limit]
  );
  return r.rows;
}

// ─── Counting ────────────────────────────────────────────────────────────────────────────────────
export async function getCountingConfig(guildId) {
  const r = await pool.query("SELECT * FROM counting_config WHERE guild_id=$1", [guildId]);
  return r.rows[0] || null;
}
export async function upsertCountingConfig(guildId, fields) {
  const { channel_id, current_count, high_score, last_user_id, failed_at } = fields;
  await pool.query(
    `INSERT INTO counting_config (guild_id, channel_id, current_count, high_score, last_user_id, failed_at)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (guild_id) DO UPDATE SET
       channel_id    = COALESCE($2, counting_config.channel_id),
       current_count = COALESCE($3, counting_config.current_count),
       high_score    = COALESCE($4, counting_config.high_score),
       last_user_id  = COALESCE($5, counting_config.last_user_id),
       failed_at     = COALESCE($6, counting_config.failed_at)`,
    [guildId, channel_id??null, current_count??null, high_score??null, last_user_id??null, failed_at??null]
  );
}
export async function getAllCountingConfigs() {
  const r = await pool.query("SELECT * FROM counting_config");
  return r.rows;
}

export async function ensureTables() {
  const schema = `
    CREATE TABLE IF NOT EXISTS user_activity (
      guild_id VARCHAR(50) NOT NULL,
      user_id VARCHAR(50) NOT NULL,
      last_active BIGINT NOT NULL DEFAULT 0,
      message_count INT NOT NULL DEFAULT 0,
      daily_message_count INT NOT NULL DEFAULT 0,
      monthly_message_count INT NOT NULL DEFAULT 0,
      activity_day VARCHAR(10),
      activity_month VARCHAR(7),
      PRIMARY KEY (guild_id, user_id)
    );
    ALTER TABLE user_activity ADD COLUMN IF NOT EXISTS daily_message_count INT NOT NULL DEFAULT 0;
    ALTER TABLE user_activity ADD COLUMN IF NOT EXISTS monthly_message_count INT NOT NULL DEFAULT 0;
    ALTER TABLE user_activity ADD COLUMN IF NOT EXISTS activity_day VARCHAR(10);
    ALTER TABLE user_activity ADD COLUMN IF NOT EXISTS activity_month VARCHAR(7);
    CREATE TABLE IF NOT EXISTS music_plays (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(50) NOT NULL,
      guild_id VARCHAR(50) NOT NULL,
      track_title VARCHAR(500) NOT NULL,
      track_uri VARCHAR(500),
      artist VARCHAR(500),
      duration BIGINT,
      played_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_music_plays_user ON music_plays(user_id, guild_id);
    CREATE INDEX IF NOT EXISTS idx_music_plays_guild ON music_plays(guild_id);
  `;
  await pool.query(schema);

  // ─── Migrate economy from guild-scoped to user-wide ─────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS economy_users (
      user_id VARCHAR(50) PRIMARY KEY,
      coins BIGINT DEFAULT 0,
      theater_credits BIGINT DEFAULT 0,
      fame BIGINT DEFAULT 0,
      exp BIGINT DEFAULT 0,
      level INT DEFAULT 1,
      rank VARCHAR(50) DEFAULT 'Stagehand',
      last_work BIGINT DEFAULT 0,
      last_perform BIGINT DEFAULT 0,
      last_daily BIGINT DEFAULT 0,
      daily_streak INT DEFAULT 0,
      inventory TEXT DEFAULT '[]'
    )
  `);

  // Economy 2.0: ledger, inventory, equipment, buffs, cooldowns and battle tables (additive).
  await ensureEconomySchema(pool);

  // One-time migration: for each user, keep the best guild record (highest level → exp → coins)
  const oldRows = await pool.query("SELECT * FROM economy").catch(() => ({ rows: [] }));
  if (oldRows.rows.length > 0) {
    const byUser = new Map();
    for (const row of oldRows.rows) {
      const uid = row.user_id;
      const existing = byUser.get(uid);
      if (!existing) {
        byUser.set(uid, row);
      } else {
        const score = r => (Number(r.level || 1) * 1_000_000) + (Number(r.exp || 0) * 1_000) + Number(r.coins || 0);
        if (score(row) > score(existing)) byUser.set(uid, row);
      }
    }
    for (const [uid, row] of byUser) {
      await pool.query(
        `INSERT INTO economy_users (user_id, coins, theater_credits, fame, exp, level, rank, last_work, last_perform, last_daily, daily_streak, inventory)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (user_id) DO NOTHING`,
        [uid, row.coins || 0, row.theater_credits || 0, row.fame || 0, row.exp || 0, row.level || 1,
         row.rank || 'Stagehand', row.last_work || 0, row.last_perform || 0, row.last_daily || 0,
         row.daily_streak || 0, row.inventory || '[]']
      );
    }
    console.log(`\u2705 Migrated ${byUser.size} users from guild-scoped economy to user-wide economy_users`);
  }

  // Ensure guild_settings has drops_channel_id column (nullable)
  await pool.query(`
    ALTER TABLE guild_settings
    ADD COLUMN IF NOT EXISTS drops_channel_id VARCHAR(50)
  `).catch(() => {});

  // Persist the three randomly-timed Theater Drops for each UTC week.
  await pool.query(`
    ALTER TABLE guild_settings
    ADD COLUMN IF NOT EXISTS theater_drop_week VARCHAR(20),
    ADD COLUMN IF NOT EXISTS theater_drop_schedule JSONB
  `).catch(() => {});

  // Ensure music_connections table for Last.fm / Spotify linking
  await pool.query(`
    CREATE TABLE IF NOT EXISTS music_connections (
      user_id VARCHAR(50) PRIMARY KEY,
      lastfm_username VARCHAR(100),
      lastfm_session_key VARCHAR(200),
      spotify_access_token VARCHAR(500),
      spotify_refresh_token VARCHAR(500),
      spotify_expires_at BIGINT DEFAULT 0,
      connected_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `).catch(() => {});

  // Last.fm: per-user opt-in (persisted, survives restarts), a retry cache for
  // scrobbles that could not be delivered, and the optional per-server summary channel.
  await pool.query(`
    ALTER TABLE music_connections
      ADD COLUMN IF NOT EXISTS scrobble_enabled BOOLEAN NOT NULL DEFAULT TRUE;
    CREATE TABLE IF NOT EXISTS lastfm_scrobble_queue (
      id BIGSERIAL PRIMARY KEY,
      user_id VARCHAR(50) NOT NULL,
      artist TEXT NOT NULL,
      track TEXT NOT NULL,
      album TEXT,
      duration INTEGER,
      played_at BIGINT NOT NULL,
      chosen_by_user BOOLEAN NOT NULL DEFAULT TRUE,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_lastfm_queue_user ON lastfm_scrobble_queue (user_id, played_at);
    CREATE TABLE IF NOT EXISTS lastfm_summary_channels (
      guild_id VARCHAR(50) PRIMARY KEY,
      channel_id VARCHAR(50) NOT NULL
    );
  `).catch((err) => console.error("❌ Last.fm table migration failed:", err.message));

  // Member of the Month: per-day activity (one row per user/channel/day, UTC), the
  // per-server config, and the winners history. Dates are ISO strings (YYYY-MM-DD)
  // so they sort and range-compare correctly without timezone surprises.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS motm_config (
      guild_id VARCHAR(50) PRIMARY KEY,
      role_id VARCHAR(50),
      blacklist_role_id VARCHAR(50),
      channel_id VARCHAR(50),
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      last_awarded_month VARCHAR(7),
      current_winner_id VARCHAR(50),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS motm_activity (
      guild_id VARCHAR(50) NOT NULL,
      day VARCHAR(10) NOT NULL,
      user_id VARCHAR(50) NOT NULL,
      channel_id VARCHAR(50) NOT NULL,
      messages INT NOT NULL DEFAULT 0,
      voice_ms BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (guild_id, day, user_id, channel_id)
    );
    CREATE INDEX IF NOT EXISTS idx_motm_activity_user ON motm_activity (guild_id, user_id, day);
    CREATE TABLE IF NOT EXISTS motm_history (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(50) NOT NULL,
      month VARCHAR(7) NOT NULL,
      user_id VARCHAR(50) NOT NULL,
      role_id VARCHAR(50),
      points NUMERIC(12,2) NOT NULL,
      messages INT NOT NULL,
      voice_ms BIGINT NOT NULL,
      kind VARCHAR(10) NOT NULL DEFAULT 'auto',
      awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_motm_history_guild ON motm_history (guild_id, awarded_at DESC);
  `).catch((err) => console.error("❌ Member of the Month table migration failed:", err.message));

  // Giveaway configuration was added after the original table. Keep this
  // migration additive so existing giveaways remain usable.
  await pool.query(`
    ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS config TEXT DEFAULT '{}';
    ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS entry_weights TEXT DEFAULT '{}';
  `).catch(() => {});

  await pool.query(`
    CREATE TABLE IF NOT EXISTS modmail_config (
      guild_id VARCHAR(50) PRIMARY KEY,
      category_id VARCHAR(50) NOT NULL,
      log_channel_id VARCHAR(50) NOT NULL,
      staff_role_id VARCHAR(50) NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      ui_config JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE modmail_config
      ADD COLUMN IF NOT EXISTS ui_config JSONB NOT NULL DEFAULT '{}'::jsonb;
    CREATE TABLE IF NOT EXISTS modmail_tickets (
      channel_id VARCHAR(50) PRIMARY KEY,
      guild_id VARCHAR(50) NOT NULL,
      user_id VARCHAR(50) NOT NULL,
      username VARCHAR(100) NOT NULL,
      category_key VARCHAR(50) NOT NULL,
      category_name VARCHAR(100) NOT NULL,
      opened_at BIGINT NOT NULL,
      open BOOLEAN NOT NULL DEFAULT TRUE
    );
    ALTER TABLE modmail_tickets
      ADD COLUMN IF NOT EXISTS transcript_channel_id VARCHAR(50),
      ADD COLUMN IF NOT EXISTS transcript_message_id VARCHAR(50);
    CREATE INDEX IF NOT EXISTS idx_modmail_tickets_user_open
      ON modmail_tickets (user_id, open);
    CREATE TABLE IF NOT EXISTS tickets (
      id VARCHAR(100) PRIMARY KEY,
      channel_id VARCHAR(50) NOT NULL,
      guild_id VARCHAR(50) NOT NULL,
      user_id VARCHAR(50) NOT NULL,
      type VARCHAR(100) NOT NULL,
      reason TEXT,
      open BOOLEAN NOT NULL DEFAULT TRUE,
      opened_at BIGINT NOT NULL,
      members TEXT NOT NULL DEFAULT '[]'
    );
    ALTER TABLE tickets
      ADD COLUMN IF NOT EXISTS transcript_channel_id VARCHAR(50),
      ADD COLUMN IF NOT EXISTS transcript_message_id VARCHAR(50);
  `);
  await pool.query(`
    ALTER TABLE guild_settings
      ADD COLUMN IF NOT EXISTS ticket_ui_config JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS booster_message_config JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS twitch_subscriber_config JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);

  console.log("\u2705 Auto-created activity, music, economy and giveaway tables; migration complete");
}

export async function getMusicConnection(userId) {
  const r = await pool.query("SELECT * FROM music_connections WHERE user_id=$1", [userId]);
  return r.rows[0] || null;
}
export async function setLastFmConnection(userId, username, sessionKey) {
  await pool.query(
    `INSERT INTO music_connections (user_id, lastfm_username, lastfm_session_key)
     VALUES ($1,$2,$3)
     ON CONFLICT (user_id) DO UPDATE SET lastfm_username=$2, lastfm_session_key=$3, connected_at=NOW()`,
    [userId, username, sessionKey]
  );
}
export async function setSpotifyConnection(userId, accessToken, refreshToken, expiresAt) {
  await pool.query(
    `INSERT INTO music_connections (user_id, spotify_access_token, spotify_refresh_token, spotify_expires_at)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (user_id) DO UPDATE SET
       spotify_access_token=$2,
       spotify_refresh_token=$3,
       spotify_expires_at=$4,
       connected_at=NOW()`,
    [userId, accessToken, refreshToken, expiresAt]
  );
}
export async function getMusicConnectionsForUsers(userIds) {
  if (!userIds?.length) return [];
  const r = await pool.query(
    "SELECT * FROM music_connections WHERE user_id = ANY($1)",
    [userIds]
  );
  return r.rows;
}

// ─── Last.fm: connection state, retry cache, summary channel ────────────────

export async function clearLastFmConnection(userId) {
  await pool.query(
    "UPDATE music_connections SET lastfm_username=NULL, lastfm_session_key=NULL WHERE user_id=$1",
    [userId]
  );
}
export async function setScrobbleEnabled(userId, enabled) {
  await pool.query(
    `INSERT INTO music_connections (user_id, scrobble_enabled) VALUES ($1,$2)
     ON CONFLICT (user_id) DO UPDATE SET scrobble_enabled=$2`,
    [userId, enabled]
  );
}
export async function enqueueScrobble(userId, e) {
  await pool.query(
    `INSERT INTO lastfm_scrobble_queue (user_id, artist, track, album, duration, played_at, chosen_by_user)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [userId, e.artist, e.track, e.album || null, e.duration ? Math.round(e.duration) : null, e.timestamp, e.chosenByUser !== false]
  );
}
/** Oldest first - Last.fm wants scrobbles delivered in order. */
export async function getQueuedScrobbles(userId, limit = 50) {
  const r = await pool.query(
    "SELECT * FROM lastfm_scrobble_queue WHERE user_id=$1 ORDER BY played_at ASC, id ASC LIMIT $2",
    [userId, limit]
  );
  return r.rows;
}
export async function deleteQueuedScrobbles(ids) {
  if (!ids?.length) return;
  await pool.query("DELETE FROM lastfm_scrobble_queue WHERE id = ANY($1)", [ids]);
}
/** Last.fm rejects scrobbles older than 14 days, so there is no point keeping them. */
export async function pruneStaleQueuedScrobbles(maxAgeSeconds = 13 * 24 * 3600) {
  const cutoff = Math.floor(Date.now() / 1000) - maxAgeSeconds;
  await pool.query("DELETE FROM lastfm_scrobble_queue WHERE played_at < $1", [cutoff]);
}
export async function getUsersWithQueuedScrobbles() {
  const r = await pool.query(
    `SELECT DISTINCT q.user_id, c.lastfm_session_key
       FROM lastfm_scrobble_queue q
       JOIN music_connections c ON c.user_id = q.user_id
      WHERE c.lastfm_session_key IS NOT NULL`
  );
  return r.rows;
}
export async function getScrobbleSummaryChannel(guildId) {
  const r = await pool.query("SELECT channel_id FROM lastfm_summary_channels WHERE guild_id=$1", [guildId]);
  return r.rows[0]?.channel_id || null;
}
export async function setScrobbleSummaryChannel(guildId, channelId) {
  if (!channelId) {
    await pool.query("DELETE FROM lastfm_summary_channels WHERE guild_id=$1", [guildId]);
    return;
  }
  await pool.query(
    `INSERT INTO lastfm_summary_channels (guild_id, channel_id) VALUES ($1,$2)
     ON CONFLICT (guild_id) DO UPDATE SET channel_id=$2`,
    [guildId, channelId]
  );
}

export async function getCountingSaves(guildId, userId) {
  const r = await pool.query("SELECT * FROM counting_saves WHERE guild_id=$1 AND user_id=$2", [guildId, userId]);
  return r.rows[0] || { guild_id: guildId, user_id: userId, saves: 0, last_daily_claim: 0 };
}
export async function upsertCountingSaves(guildId, userId, fields) {
  const keys = Object.keys(fields);
  const setClauses = keys.map((k, i) => `${k} = $${i + 3}`).join(", ");
  await pool.query(
    `INSERT INTO counting_saves (guild_id, user_id, ${keys.join(", ")})
     VALUES ($1, $2, ${keys.map((_, i) => `$${i + 3}`).join(", ")})
     ON CONFLICT (guild_id, user_id) DO UPDATE SET ${setClauses}`,
    [guildId, userId, ...keys.map(k => fields[k])]
  );
}
export async function getGuildSaves(guildId) {
  const r = await pool.query("SELECT saves FROM counting_guild_saves WHERE guild_id=$1", [guildId]);
  return r.rows[0]?.saves || 0;
}
export async function setGuildSaves(guildId, saves) {
  await pool.query(
    `INSERT INTO counting_guild_saves (guild_id, saves) VALUES ($1,$2)
     ON CONFLICT (guild_id) DO UPDATE SET saves=$2`,
    [guildId, saves]
  );
}

// ─── Starboards ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function createStarboard(guildId, name, emoji, channelId) {
  const r = await pool.query(
    `INSERT INTO starboards (guild_id, name, emoji, channel_id)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (guild_id, name) DO UPDATE SET
       emoji = EXCLUDED.emoji,
       channel_id = EXCLUDED.channel_id,
       enabled = true,
       updated_at = NOW()
     RETURNING *`,
    [guildId, name, emoji, channelId]
  );
  return r.rows[0];
}
export async function deleteStarboard(guildId, name) {
  await pool.query("DELETE FROM starboards WHERE guild_id=$1 AND name=$2", [guildId, name]);
}
export async function getStarboard(guildId, name) {
  const r = await pool.query("SELECT * FROM starboards WHERE guild_id=$1 AND name=$2", [guildId, name]);
  return r.rows[0] || null;
}
export async function getStarboardsByGuild(guildId) {
  const r = await pool.query("SELECT * FROM starboards WHERE guild_id=$1", [guildId]);
  return r.rows;
}
export async function getAllStarboards() {
  const r = await pool.query("SELECT * FROM starboards");
  return r.rows;
}
export async function updateStarboard(guildId, name, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const setClauses = keys.map((k, i) => `${k} = $${i + 3}`).join(", ");
  const vals = [guildId, name, ...keys.map(k => fields[k])];
  await pool.query(
    `UPDATE starboards SET ${setClauses}, updated_at = NOW() WHERE guild_id = $1 AND name = $2`,
    vals
  );
}
export async function getStarboardByEmoji(guildId, emoji) {
  const r = await pool.query("SELECT * FROM starboards WHERE guild_id=$1 AND emoji=$2", [guildId, emoji]);
  return r.rows[0] || null;
}

// ─── Starboard Entries ─────────────────────────────────────────────────────────────────────────────────────────────────
export async function getAllStarboardEntries() {
  const r = await pool.query("SELECT e.*, s.emoji FROM starboard_entries e JOIN starboards s ON e.starboard_id = s.id");
  return r.rows;
}
export async function upsertStarboardEntry(guildId, starboardId, channelId, messageId, starboardMsgId, starCount) {
  await pool.query(
    `INSERT INTO starboard_entries (guild_id, starboard_id, channel_id, message_id, starboard_msg_id, star_count)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (guild_id, starboard_id, message_id) DO UPDATE SET
       starboard_msg_id = $5,
       star_count = $6,
       updated_at = NOW()`,
    [guildId, starboardId, channelId, messageId, starboardMsgId, starCount]
  );
}
export async function updateStarboardEntry(guildId, starboardId, messageId, starCount, deleted = false) {
  if (deleted) {
    await pool.query(
      "DELETE FROM starboard_entries WHERE guild_id=$1 AND starboard_id=$2 AND message_id=$3",
      [guildId, starboardId, messageId]
    );
  } else {
    await pool.query(
      "UPDATE starboard_entries SET star_count=$4, updated_at=NOW() WHERE guild_id=$1 AND starboard_id=$2 AND message_id=$3",
      [guildId, starboardId, messageId, starCount]
    );
  }
}
export async function getStarboardEntries(guildId, starboardId) {
  const r = await pool.query(
    "SELECT * FROM starboard_entries WHERE guild_id=$1 AND starboard_id=$2",
    [guildId, starboardId]
  );
  return r.rows;
}
export async function getStarboardStats(guildId, starboardId) {
  const r1 = await pool.query(
    "SELECT COUNT(*) AS total FROM starboard_entries WHERE guild_id=$1 AND starboard_id=$2",
    [guildId, starboardId]
  );
  const r2 = await pool.query(
    "SELECT COALESCE(SUM(star_count),0) AS total FROM starboard_entries WHERE guild_id=$1 AND starboard_id=$2",
    [guildId, starboardId]
  );
  const r3 = await pool.query(
    "SELECT message_id, star_count FROM starboard_entries WHERE guild_id=$1 AND starboard_id=$2 ORDER BY star_count DESC LIMIT 1",
    [guildId, starboardId]
  );
  return {
    total: parseInt(r1.rows[0].total),
    totalStars: parseInt(r2.rows[0].total),
    top: r3.rows[0] ? `Message ID: ${r3.rows[0].message_id} with ${r3.rows[0].star_count} stars` : "No entries yet",
  };
}

// ─── UID Registrations ───────────────────────────────────────────────────────────────────────────────────
export async function registerUidDb(discordId, uid) {
  await pool.query(
    "INSERT INTO uid_registrations (discord_id, uid) VALUES ($1,$2) ON CONFLICT (discord_id) DO UPDATE SET uid=$2, registered_at=NOW()",
    [discordId, uid]
  );
}
export async function getUidDb(discordId) {
  const r = await pool.query("SELECT uid FROM uid_registrations WHERE discord_id=$1", [discordId]);
  return r.rows[0]?.uid || null;
}

// ─── Startup Hydration ───────────────────────────────────────────────────────────────────────────────────────
function parseJsonObject(value) {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value || "{}") : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}
export async function hydrateStore(store) {
  const [afk, sticky, tix, giveaways, trigs, cds, settings, countingRows, allStarboards, allEntries, modmailConfigs, modmailTickets] = await Promise.all([
    getAllAfk(), getAllSticky(), getAllTickets(), getAllGiveaways(),
    getAllTriggers(), getAllCountdowns(), getAllGuildSettings(), getAllCountingConfigs(),
    getAllStarboards(), getAllStarboardEntries(), getAllModmailConfigs(), getAllModmailTickets(),
  ]);

  for (const row of afk) {
    const since = Number(row.since);
    if (!Number.isFinite(since) || since <= 0 || Date.now() - since > MAX_AFK_AGE_MS) {
      await clearAfk(row.guild_id, row.user_id).catch(() => {});
      continue;
    }
    store.afkUsers.set(`${row.guild_id}:${row.user_id}`, {
      userId: row.user_id, guildId: row.guild_id, reason: row.reason, since,
    });
  }
  for (const row of sticky) {
    store.stickyMessages.set(`${row.guild_id}:${row.channel_id}`, {
      title: row.title, content: row.content, color: row.color,
      lastMessageId: row.last_message_id, type: row.sticky_type || "embed",
    });
  }
  for (const row of tix) {
    store.tickets.set(row.id, {
      id: row.id, channelId: row.channel_id, guildId: row.guild_id,
      userId: row.user_id, type: row.type, reason: row.reason,
      open: row.open, openedAt: Number(row.opened_at), members: JSON.parse(row.members || "[]"),
      transcriptChannelId: row.transcript_channel_id || null,
      transcriptMessageId: row.transcript_message_id || null,
    });
  }
  for (const row of giveaways) {
    const entrantList = JSON.parse(row.entrants || "[]");
    store.giveaways.set(row.message_id, {
      messageId: row.message_id, prize: row.prize,
      winnerCount: row.winner_count, endTime: Number(row.end_time),
      hostId: row.host_id, guildId: row.guild_id, channelId: row.channel_id,
      ended: row.ended, winners: JSON.parse(row.winners || "[]"), entrants: new Set(entrantList),
      ...(JSON.parse(row.config || "{}")),
      entryWeights: JSON.parse(row.entry_weights || "{}"),
    });
  }
  for (const row of countingRows) {
    store.countingChannels.set(row.guild_id, {
      channelId: row.channel_id, currentCount: Number(row.current_count || 0),
      highScore: Number(row.high_score || 0), lastUserId: row.last_user_id, failedAt: Number(row.failed_at || 0),
    });
  }
  for (const row of trigs) {
    if (!store.triggers.has(row.guild_id)) store.triggers.set(row.guild_id, []);
    store.triggers.get(row.guild_id).push({ phrase: row.phrase, response: row.response, exact: row.exact });
  }
  for (const row of cds) {
    store.countdowns.set(row.guild_id, { name: row.name, unixTs: Number(row.unix_ts), description: row.description });
    if (row.pinned_channel_id) {
      store.pinnedCountdowns.set(row.guild_id, { channelId: row.pinned_channel_id, messageId: row.pinned_message_id });
    }
  }
  for (const row of allStarboards) {
    store.starboards.set(`${row.guild_id}:${row.emoji}`, {
      id: row.id,
      name: row.name,
      emoji: row.emoji,
      channelId: row.channel_id,
      threshold: row.threshold,
      selfStar: row.self_star,
      enabled: row.enabled,
      blacklist: JSON.parse(row.blacklist || "[]"),
    });
  }
  for (const row of allEntries) {
    store.starboardEntries.set(`${row.guild_id}:${row.emoji}:${row.message_id}`, {
      guildId: row.guild_id,
      starboardId: row.starboard_id,
      channelId: row.channel_id,
      messageId: row.message_id,
      starboardMsgId: row.starboard_msg_id,
      starCount: row.star_count,
    });
  }
  for (const row of settings) {
    if (row.drops_channel_id) store.dropChannels.set(row.guild_id, { channelId: row.drops_channel_id });
    if (row.theater_drop_week && row.theater_drop_schedule) {
      try {
        const schedule = typeof row.theater_drop_schedule === "string"
          ? JSON.parse(row.theater_drop_schedule)
          : row.theater_drop_schedule;
        if (Array.isArray(schedule?.slots)) {
          store.dropSchedules.set(row.guild_id, {
            weekKey: row.theater_drop_week,
            slots: schedule.slots,
          });
        }
      } catch {}
    }

    if (row.admin_role_id) store.adminRoles.set(row.guild_id, row.admin_role_id);

    if (row.welcome_channel_id) {
      store.welcomeChannels.set(row.guild_id, {
        channelId:   row.welcome_channel_id,
        title:       row.welcome_title       || null,
        message:     row.welcome_description || null,
        color:       row.welcome_color       || 0xE84057,
        thumbnail:   row.welcome_thumbnail   || "avatar",
        image:       row.welcome_image_url   || null,
        showFields:  row.welcome_show_fields !== false,
      });
    }

    let ticketUiConfig = {};
    try {
      ticketUiConfig = typeof row.ticket_ui_config === "string"
        ? JSON.parse(row.ticket_ui_config || "{}")
        : (row.ticket_ui_config || {});
    } catch {}
    store.ticketConfig.set(row.guild_id, {
      supportCategoryId:     row.ticket_support_category,
      appealCategoryId:      row.ticket_appeal_category,
      partnershipCategoryId: row.ticket_partnership_category,
      staffRoleId:           row.staff_role_id,
      logChannelId:          row.ticket_log_channel,
      ...ticketUiConfig,
    });
    const boosterConfig = parseJsonObject(row.booster_message_config);
    if (Object.keys(boosterConfig).length) {
      store.boosterConfigs.set(row.guild_id, boosterConfig);
    }
    const twitchSubscriberConfig = parseJsonObject(row.twitch_subscriber_config);
    if (Object.keys(twitchSubscriberConfig).length) {
      store.twitchSubscriberConfigs.set(row.guild_id, twitchSubscriberConfig);
    }
    store.loggingConfig.set(row.guild_id, {
      enabled:   row.logging_enabled,
      channelId: row.log_channel_id,
      events:    JSON.parse(row.log_events || "[]"),
    });
  }
  for (const row of modmailConfigs) {
    let uiConfig = {};
    try {
      uiConfig = typeof row.ui_config === "string"
        ? JSON.parse(row.ui_config || "{}")
        : (row.ui_config || {});
    } catch {}
    store.modmailConfigs.set(row.guild_id, {
      guildId: row.guild_id,
      categoryId: row.category_id,
      logChannelId: row.log_channel_id,
      staffRoleId: row.staff_role_id,
      enabled: row.enabled,
      ...uiConfig,
    });
  }
  for (const row of modmailTickets) {
    store.modmailTickets.set(row.channel_id, {
      channelId: row.channel_id,
      guildId: row.guild_id,
      userId: row.user_id,
      username: row.username,
      categoryKey: row.category_key,
      categoryName: row.category_name,
      openedAt: Number(row.opened_at),
      open: row.open,
      transcriptChannelId: row.transcript_channel_id || null,
      transcriptMessageId: row.transcript_message_id || null,
    });
  }

  console.log(`✅ DB hydrated — afk:${store.afkUsers.size} sticky:${sticky.length} tickets:${tix.length} modmail:${modmailTickets.length} giveaways:${giveaways.length} triggers:${trigs.length} counting:${countingRows.length} starboards:${allStarboards.length} entries:${allEntries.length}`);
}
