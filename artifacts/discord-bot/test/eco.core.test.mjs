// Run with:  ECO_TEST_DATABASE_URL=postgres://... node --test artifacts/discord-bot/test/eco.core.test.mjs
// The economy core against a REAL Postgres: atomic balance changes, cooldown claims, inventory,
// buffs, the ledger and the inventory migration. Skipped unless ECO_TEST_DATABASE_URL is set.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

const URL = process.env.ECO_TEST_DATABASE_URL;
const opts = { skip: URL ? false : "set ECO_TEST_DATABASE_URL to run the economy database tests" };

let testPool, base, core, schema;
const U = (n) => `93000000000000${String(n).padStart(4, "0")}`;
const RUN_USERS = Array.from({ length: 40 }, (_, i) => U(i));

before(async () => {
  if (!URL) return;
  process.env.DATABASE_URL = URL;
  testPool = new pg.Pool({ connectionString: URL, max: 20 });
  base = await import("../src/db/index.js");
  base.pool.query = (...a) => testPool.query(...a);
  base.pool.connect = () => testPool.connect();
  await testPool.query("CREATE TABLE IF NOT EXISTS guild_settings (guild_id VARCHAR(50) PRIMARY KEY)");
  core = await import("../src/economy/core.js");
  schema = await import("../src/economy/schema.js");
  await base.ensureTables();
  await clean();
});
after(async () => { if (!URL) return; await clean(); await testPool.end(); });

async function clean() {
  for (const t of ["economy_users", "eco_ledger", "eco_inventory", "eco_equipment", "eco_buffs", "eco_cooldowns"]) {
    await testPool.query(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [RUN_USERS]);
  }
}
const row = async (id) => (await testPool.query("SELECT * FROM economy_users WHERE user_id = $1", [id])).rows[0];
const give = (id, coins) => core.applyDelta(id, { coins }, { reason: "test_setup" });

// ─── balances ───────────────────────────────────────────────────────────────

test("applyDelta credits several currencies at once and writes one ledger row per change", opts, async () => {
  const r = await core.applyDelta(U(1), { coins: 250, theater_credits: 30, fame: 15, exp: 40 }, { reason: "perform", source: "economy", meta: { combo: 2 } });
  assert.deepEqual([r.account.coins, r.account.theater_credits, r.account.fame, r.account.exp], [250, 30, 15, 40]);
  const led = (await testPool.query("SELECT currency, amount, balance_after, reason, source, meta FROM eco_ledger WHERE user_id = $1 ORDER BY currency", [U(1)])).rows;
  assert.deepEqual(led.map((l) => [l.currency, Number(l.amount), Number(l.balance_after)]), [["coins", 250, 250], ["exp", 40, 40], ["fame", 15, 15], ["theater_credits", 30, 30]]);
  assert.ok(led.every((l) => l.reason === "perform" && l.source === "economy" && l.meta.combo === 2));
});

test("a zero change writes nothing; negative fame/EXP and missing reasons are rejected", opts, async () => {
  const before = (await testPool.query("SELECT COUNT(*)::int n FROM eco_ledger WHERE user_id = $1", [U(1)])).rows[0].n;
  await core.applyDelta(U(1), {}, { reason: "noop" });
  assert.equal((await testPool.query("SELECT COUNT(*)::int n FROM eco_ledger WHERE user_id = $1", [U(1)])).rows[0].n, before);
  await assert.rejects(() => core.applyDelta(U(1), { fame: -1 }, { reason: "x" }), RangeError);
  await assert.rejects(() => core.applyDelta(U(1), { exp: -1 }, { reason: "x" }), RangeError);
  await assert.rejects(() => core.applyDelta(U(1), { coins: 1 }, {}), TypeError);
  await assert.rejects(() => core.applyDelta(U(1), { coins: NaN }, { reason: "x" }), RangeError);
});

test("spending more than you have is refused and changes nothing, in any currency", opts, async () => {
  await give(U(2), 100);
  assert.equal(await core.spend(U(2), "coins", 101, { reason: "shop" }), null);
  assert.equal(await core.applyDelta(U(2), { coins: -50, theater_credits: -1 }, { reason: "shop" }), null, "a mixed change is all-or-nothing");
  assert.equal(Number((await row(U(2))).coins), 100);
  const ok = await core.spend(U(2), "coins", 100, { reason: "shop" });
  assert.equal(ok.account.coins, 0);
});

test("CONCURRENCY: 60 simultaneous 10-coin purchases against 100 coins -> exactly 10 succeed, never below zero", opts, async () => {
  await give(U(3), 100);
  const results = await Promise.all(Array.from({ length: 60 }, () => core.spend(U(3), "coins", 10, { reason: "shop" })));
  assert.equal(results.filter(Boolean).length, 10);
  assert.equal(Number((await row(U(3))).coins), 0);
  const spent = await core.ledgerSum(U(3), { reasonPrefix: "shop", sign: -1 });
  assert.equal(spent, -100, "the ledger shows exactly what was spent");
});

test("CONCURRENCY: 80 simultaneous +1 credits all land (the old read-then-write version lost some)", opts, async () => {
  await Promise.all(Array.from({ length: 80 }, () => core.applyDelta(U(4), { coins: 1, exp: 2 }, { reason: "chat" })));
  const r = await row(U(4));
  assert.deepEqual([Number(r.coins), Number(r.exp)], [80, 160]);
  assert.equal(await core.ledgerCount(U(4), { reason: "chat" }), 160, "80 coin rows + 80 exp rows");
});

test("level and rank follow EXP, and a level-up is reported exactly once", opts, async () => {
  const a = await core.applyDelta(U(5), { exp: 99 }, { reason: "chat" });
  assert.equal(a.levelUp, null);
  const b = await core.applyDelta(U(5), { exp: 1 }, { reason: "chat" });
  assert.deepEqual(b.levelUp, { from: 1, to: 2, rank: "Stagehand" });
  const c = await core.applyDelta(U(5), { exp: 1 }, { reason: "chat" });
  assert.equal(c.levelUp, null);
  const big = await core.applyDelta(U(5), { exp: 330_000 }, { reason: "test" });
  assert.equal(big.account.level, 35);
  assert.equal(big.account.rank, "Idol");
  const stored = await row(U(5));
  assert.deepEqual([stored.level, stored.rank], [35, "Idol"], "the stored columns are kept in step");
});

// ─── transfers ──────────────────────────────────────────────────────────────

test("transfer moves coins, burns the tax, logs both sides, and conserves money", opts, async () => {
  await give(U(6), 1000);
  const r = await core.transfer(U(6), U(7), 200, { taxRate: 0.05 });
  assert.deepEqual(r, { sent: 200, received: 190, tax: 10 });
  assert.deepEqual([Number((await row(U(6))).coins), Number((await row(U(7))).coins)], [800, 190]);
  assert.equal(await core.ledgerSum(U(6), { reasonPrefix: "transfer_out" }), -200);
  assert.equal(await core.ledgerSum(U(7), { reasonPrefix: "transfer_in" }), 190);
});

test("transfer refuses an unaffordable amount without touching either account", opts, async () => {
  await give(U(8), 50);
  assert.equal(await core.transfer(U(8), U(9), 51), null);
  assert.equal(Number((await row(U(8))).coins), 50);
  assert.equal((await row(U(9)))?.coins ?? 0, 0);
});

test("CONCURRENCY: simultaneous transfers can't overdraw the sender or create money", opts, async () => {
  await give(U(10), 500);
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => core.transfer(U(10), U(11 + (i % 3)), 100)));
  assert.equal(results.filter(Boolean).length, 5);
  const total = [10, 11, 12, 13].reduce(async (acc, i) => (await acc) + Number((await row(U(i)))?.coins ?? 0), Promise.resolve(0));
  assert.equal(await total, 500, "not a coin more or less than we started with");
});

// ─── cooldowns ──────────────────────────────────────────────────────────────

test("CONCURRENCY: 25 simultaneous perform claims -> only one wins (no double pay)", opts, async () => {
  const now = 1_700_000_000_000;
  const claims = await Promise.all(Array.from({ length: 25 }, () => core.claimCooldown(U(14), "last_perform", 30 * 60_000, { now })));
  assert.equal(claims.filter((c) => c.ok).length, 1);
  const loser = claims.find((c) => !c.ok);
  assert.equal(loser.remainingMs, 30 * 60_000);
  assert.equal((await core.claimCooldown(U(14), "last_perform", 30 * 60_000, { now: now + 10 * 60_000 })).remainingMs, 20 * 60_000);
  assert.equal((await core.claimCooldown(U(14), "last_perform", 30 * 60_000, { now: now + 30 * 60_000 })).ok, true, "claimable again once it has passed");
});

test("only the known cooldown columns can be claimed", opts, async () => {
  await assert.rejects(() => core.claimCooldown(U(14), "coins; DROP TABLE economy_users", 1000), RangeError);
});

test("daily: one winner among simultaneous claims, streak grows within the grace window and resets after it", opts, async () => {
  const day = 86_400_000, t0 = 1_700_000_000_000;
  const first = await Promise.all(Array.from({ length: 15 }, () => core.claimDaily(U(15), { now: t0 })));
  assert.equal(first.filter((c) => c.ok).length, 1);
  assert.equal(first.find((c) => c.ok).streak, 1);
  assert.equal((await core.claimDaily(U(15), { now: t0 + day })).streak, 2);
  assert.equal((await core.claimDaily(U(15), { now: t0 + 2 * day + 3_600_000 })).streak, 3, "within 48h of the last claim");
  assert.equal((await core.claimDaily(U(15), { now: t0 + 6 * day })).streak, 1, "missed days reset it");
  const early = await core.claimDaily(U(15), { now: t0 + 6 * day + 1000 });
  assert.equal(early.ok, false);
  assert.ok(early.remainingMs > 0 && early.remainingMs < day);
});

test("named cooldowns: single winner, remaining time, and release", opts, async () => {
  const now = 1_700_000_000_000;
  const claims = await Promise.all(Array.from({ length: 20 }, () => core.claimKeyCooldown(U(16), "gamble", 20_000, { now })));
  assert.equal(claims.filter((c) => c.ok).length, 1);
  assert.equal((await core.claimKeyCooldown(U(16), "gamble", 20_000, { now: now + 5_000 })).remainingMs, 15_000);
  await core.releaseKeyCooldown(U(16), "gamble");
  assert.equal((await core.claimKeyCooldown(U(16), "gamble", 20_000, { now: now + 6_000 })).ok, true);
  assert.equal((await core.claimKeyCooldown(U(17), "gamble", 20_000, { now })).ok, true, "per user");
});

// ─── inventory, equipment, buffs ────────────────────────────────────────────

test("inventory: counts stack, removal never goes below zero, and CONCURRENT removals can't duplicate an item", opts, async () => {
  await core.addItem(U(18), "grace_blessing", 3);
  await core.addItem(U(18), "grace_blessing", 1);
  assert.deepEqual(await core.getInventory(U(18)), { grace_blessing: 4 });
  const removed = await Promise.all(Array.from({ length: 12 }, () => core.removeItem(U(18), "grace_blessing", 1)));
  assert.equal(removed.filter(Boolean).length, 4);
  assert.deepEqual(await core.getInventory(U(18)), {}, "empty rows are cleaned up");
  assert.equal(await core.removeItem(U(18), "grace_blessing", 1), false);
});

test("equipment: you can only wear what you own, one item per slot, and it can be taken off", opts, async () => {
  assert.equal(await core.equipItem(U(19), "head", "lotus_circlet"), false, "not owned");
  await core.addItem(U(19), "lotus_circlet", 1);
  await core.addItem(U(19), "sunlit_tiara", 1);
  assert.equal(await core.equipItem(U(19), "head", "lotus_circlet"), true);
  assert.equal(await core.equipItem(U(19), "head", "sunlit_tiara"), true);
  assert.deepEqual(await core.getEquipment(U(19)), { head: "sunlit_tiara" });
  assert.equal(await core.unequipSlot(U(19), "head"), true);
  assert.equal(await core.unequipSlot(U(19), "head"), false);
  assert.deepEqual(await core.getEquipment(U(19)), {});
});

test("buffs: timed buffs expire, charges stack, and CONCURRENT uses can't exceed the charges", opts, async () => {
  const now = 1_700_000_000_000;
  await core.activateBuff(U(20), "moonlit", { durationMs: 3_600_000, now });
  assert.ok((await core.getActiveBuffs(U(20), { now: now + 3_599_000 })).moonlit);
  assert.equal((await core.getActiveBuffs(U(20), { now: now + 3_601_000 })).moonlit, undefined, "expired");

  await core.activateBuff(U(20), "spotlight", { charges: 3 });
  await core.activateBuff(U(20), "spotlight", { charges: 2 });
  assert.equal((await core.getActiveBuffs(U(20))).spotlight.charges, 5);
  const used = await Promise.all(Array.from({ length: 12 }, () => core.consumeCharge(U(20), "spotlight")));
  assert.equal(used.filter(Boolean).length, 5);
  assert.equal((await core.getActiveBuffs(U(20))).spotlight, undefined, "gone when the charges run out");
});

// ─── ledger ─────────────────────────────────────────────────────────────────

test("ledger queries respect reason prefix, direction and time window", opts, async () => {
  await core.applyDelta(U(21), { coins: 500 }, { reason: "gamble_win" });
  await core.applyDelta(U(21), { coins: -200 }, { reason: "gamble_bet" });
  await core.applyDelta(U(21), { coins: -50 }, { reason: "shop_buy" });
  assert.equal(await core.ledgerSum(U(21), { reasonPrefix: "gamble" }), 300);
  assert.equal(await core.ledgerSum(U(21), { reasonPrefix: "gamble", sign: -1 }), -200);
  assert.equal(await core.ledgerSum(U(21), {}), 250);
  assert.equal(await core.ledgerSum(U(21), { sinceMs: Date.now() + 60_000 }), 0, "nothing in the future");
  assert.equal(await core.ledgerCount(U(21), { reason: "shop_buy" }), 1);
});

// ─── migration ──────────────────────────────────────────────────────────────

test("inventory migration: JSON lists become quantities, it's idempotent, bad data is skipped, the old column stays", opts, async () => {
  await testPool.query("INSERT INTO economy_users (user_id, inventory) VALUES ($1, $2), ($3, $4), ($5, $6), ($7, '[]')",
    [U(30), JSON.stringify(["grace_blessing", "stage_relic", "grace_blessing"]), U(31), "not json {{{", U(32), JSON.stringify({ oops: true }), U(33)]);
  await testPool.query("INSERT INTO economy_users (user_id, inventory) VALUES ($1, NULL)", [U(35)]);
  await schema.migrateInventories(testPool, { log() {}, warn() {}, error() {} });
  assert.equal((await row(U(35))).inv_migrated, true, "a NULL inventory is flagged too");
  assert.deepEqual(await core.getInventory(U(30)), { grace_blessing: 2, stage_relic: 1 });
  assert.deepEqual(await core.getInventory(U(31)), {});
  assert.deepEqual(await core.getInventory(U(32)), {});
  assert.equal((await row(U(30))).inventory, JSON.stringify(["grace_blessing", "stage_relic", "grace_blessing"]), "old column untouched (rollback-safe)");
  for (const n of [30, 31, 32, 33]) assert.equal((await row(U(n))).inv_migrated, true, `user ${n} marked migrated`);

  await schema.migrateInventories(testPool, { log() {}, warn() {}, error() {} });   // run again
  assert.deepEqual(await core.getInventory(U(30)), { grace_blessing: 2, stage_relic: 1 }, "no double counting");
});

test("ledger retention: old chat rows go after 14 days, other rows after 180, recent ones stay", opts, async () => {
  const id = U(34);
  await core.applyDelta(id, { coins: 10 }, { reason: "chat" });
  await core.applyDelta(id, { coins: 10 }, { reason: "chat" });
  await core.applyDelta(id, { coins: 10 }, { reason: "perform" });
  await core.applyDelta(id, { coins: 10 }, { reason: "perform" });
  const rows = (await testPool.query("SELECT id, reason FROM eco_ledger WHERE user_id = $1 ORDER BY id", [id])).rows;
  // age: chat #1 -> 20 days (pruned), chat #2 -> 10 days (kept), perform #1 -> 200 days (pruned), perform #2 -> 20 days (kept)
  const ages = [20, 10, 200, 20];
  for (let i = 0; i < 4; i++) await testPool.query("UPDATE eco_ledger SET created_at = NOW() - make_interval(days => $2) WHERE id = $1", [rows[i].id, ages[i]]);
  const res = await core.pruneLedger();
  assert.ok(res.chat >= 1 && res.other >= 1);
  const left = (await testPool.query("SELECT reason FROM eco_ledger WHERE user_id = $1 AND currency = 'coins' ORDER BY id", [id])).rows.map((r) => r.reason);
  assert.deepEqual(left, ["chat", "perform"]);
});

test("startup schema is safe to run repeatedly", opts, async () => {
  await base.ensureTables();
  await base.ensureTables();
  const t = await testPool.query("SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'eco\\_%' ORDER BY 1");
  assert.deepEqual(t.rows.map((x) => x.table_name), ["eco_battle_stats", "eco_battles", "eco_buffs", "eco_cooldowns", "eco_equipment", "eco_inventory", "eco_ledger"]);
});
