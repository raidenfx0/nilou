/**
 * Economy 2.0 tables. Everything here is additive: `economy_users` keeps all its columns
 * (including the old JSON `inventory`), so rolling back to the previous version loses nothing.
 */

const DDL = `
  ALTER TABLE economy_users ADD COLUMN IF NOT EXISTS inv_migrated BOOLEAN NOT NULL DEFAULT FALSE;

  -- One row per balance change: who, which currency, how much, the balance afterwards, and why.
  CREATE TABLE IF NOT EXISTS eco_ledger (
    id BIGSERIAL PRIMARY KEY,
    user_id VARCHAR(50) NOT NULL,
    currency VARCHAR(20) NOT NULL,
    amount BIGINT NOT NULL,
    balance_after BIGINT NOT NULL,
    reason VARCHAR(40) NOT NULL,
    source VARCHAR(40),
    meta JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_eco_ledger_user ON eco_ledger (user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_eco_ledger_reason ON eco_ledger (reason, created_at DESC);

  CREATE TABLE IF NOT EXISTS eco_inventory (
    user_id VARCHAR(50) NOT NULL,
    item_id VARCHAR(50) NOT NULL,
    qty INT NOT NULL CHECK (qty >= 0),
    PRIMARY KEY (user_id, item_id)
  );

  CREATE TABLE IF NOT EXISTS eco_equipment (
    user_id VARCHAR(50) NOT NULL,
    slot VARCHAR(20) NOT NULL,
    item_id VARCHAR(50) NOT NULL,
    PRIMARY KEY (user_id, slot)
  );

  -- Timed or charge-based buffs from consumables (expires_at and/or charges).
  CREATE TABLE IF NOT EXISTS eco_buffs (
    user_id VARCHAR(50) NOT NULL,
    buff_id VARCHAR(40) NOT NULL,
    expires_at BIGINT,
    charges INT,
    PRIMARY KEY (user_id, buff_id)
  );

  -- Cooldowns that don't have a column of their own (gambling, battles, ...).
  CREATE TABLE IF NOT EXISTS eco_cooldowns (
    user_id VARCHAR(50) NOT NULL,
    key VARCHAR(40) NOT NULL,
    until BIGINT NOT NULL,
    PRIMARY KEY (user_id, key)
  );

  -- Dance battles: the escrow record that lets stakes be refunded if the bot restarts mid-battle.
  CREATE TABLE IF NOT EXISTS eco_battles (
    id VARCHAR(40) PRIMARY KEY,
    p1 VARCHAR(50) NOT NULL,
    p2 VARCHAR(50) NOT NULL,
    stake BIGINT NOT NULL DEFAULT 0,
    tax BIGINT NOT NULL DEFAULT 0,
    status VARCHAR(12) NOT NULL DEFAULT 'active',
    winner VARCHAR(50),
    rounds INT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS idx_eco_battles_pair ON eco_battles (p1, p2, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_eco_battles_status ON eco_battles (status);

  CREATE TABLE IF NOT EXISTS eco_battle_stats (
    user_id VARCHAR(50) PRIMARY KEY,
    wins INT NOT NULL DEFAULT 0,
    losses INT NOT NULL DEFAULT 0,
    draws INT NOT NULL DEFAULT 0,
    streak INT NOT NULL DEFAULT 0,
    best_streak INT NOT NULL DEFAULT 0,
    rating INT NOT NULL DEFAULT 1000,
    last_battle_at TIMESTAMPTZ
  );
`;

/**
 * Move the old JSON inventories (["grace_blessing","grace_blessing",...]) into eco_inventory.
 * Each user is migrated once, in its own transaction, and the old column is left untouched.
 * A user whose JSON is unreadable is skipped (and marked, so startup isn't blocked forever).
 */
export async function migrateInventories(pool, log = console) {
  // The vast majority of players have nothing to move: flag them all in one statement, then only
  // loop over the few with items, so startup stays fast on a big database.
  await pool.query(
    "UPDATE economy_users SET inv_migrated = TRUE WHERE inv_migrated = FALSE AND (inventory IS NULL OR inventory IN ('', '[]'))",
  );
  const { rows } = await pool.query("SELECT user_id, inventory FROM economy_users WHERE inv_migrated = FALSE");
  let moved = 0;
  for (const row of rows) {
    let items = [];
    try {
      const parsed = JSON.parse(row.inventory || "[]");
      if (Array.isArray(parsed)) items = parsed.filter((x) => typeof x === "string" && x);
    } catch {
      log.warn?.(`⚠️ Economy: unreadable inventory for ${row.user_id}; leaving it as is.`);
    }
    const counts = new Map();
    for (const id of items) counts.set(id, (counts.get(id) || 0) + 1);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const [itemId, qty] of counts) {
        await client.query(
          `INSERT INTO eco_inventory (user_id, item_id, qty) VALUES ($1, $2, $3)
           ON CONFLICT (user_id, item_id) DO UPDATE SET qty = eco_inventory.qty + EXCLUDED.qty`,
          [row.user_id, itemId, qty],
        );
      }
      await client.query("UPDATE economy_users SET inv_migrated = TRUE WHERE user_id = $1", [row.user_id]);
      await client.query("COMMIT");
      if (counts.size) moved++;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      log.error?.(`❌ Economy: inventory migration failed for ${row.user_id}: ${err.message}`);
    } finally {
      client.release();
    }
  }
  if (moved) log.log?.(`🎒 Economy: moved ${moved} inventories into the new table.`);
}

export async function ensureEconomySchema(pool, log = console) {
  await pool.query(DDL);
  await migrateInventories(pool, log);
}
