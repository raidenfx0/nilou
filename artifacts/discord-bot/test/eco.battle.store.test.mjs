// Run with:  ECO_TEST_DATABASE_URL=postgres://... node --test artifacts/discord-bot/test/eco.battle.store.test.mjs
// Dance Battle escrow, payouts, refunds, ratings and anti-farming limits against a REAL Postgres.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

const URL = process.env.ECO_TEST_DATABASE_URL;
const opts = { skip: URL ? false : "set ECO_TEST_DATABASE_URL to run the battle database tests" };

let testPool, base, core, store;
const U = (n) => `94000000000000${String(n).padStart(4, "0")}`;
const USERS = Array.from({ length: 60 }, (_, i) => U(i));
let seq = 0;
const bid = () => `test-battle-${Date.now()}-${++seq}`;

before(async () => {
  if (!URL) return;
  process.env.DATABASE_URL = URL;
  testPool = new pg.Pool({ connectionString: URL, max: 20 });
  base = await import("../src/db/index.js");
  base.pool.query = (...a) => testPool.query(...a);
  base.pool.connect = () => testPool.connect();
  await testPool.query("CREATE TABLE IF NOT EXISTS guild_settings (guild_id VARCHAR(50) PRIMARY KEY)");
  core = await import("../src/economy/core.js");
  store = await import("../src/economy/battle/store.js");
  await base.ensureTables();
  await clean();
});
after(async () => { if (!URL) return; await clean(); await testPool.end(); });

async function clean() {
  for (const t of ["economy_users", "eco_ledger", "eco_battle_stats"]) await testPool.query(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [USERS]);
  await testPool.query("DELETE FROM eco_battles WHERE p1 = ANY($1) OR p2 = ANY($1)", [USERS]);
}
const give = (id, coins) => core.applyDelta(id, { coins }, { reason: "test_setup" });
const coins = async (id) => (await core.getAccount(id)).coins;
const status = async (id) => (await testPool.query("SELECT * FROM eco_battles WHERE id = $1", [id])).rows[0];

test("escrow takes both stakes atomically and records the battle", opts, async () => {
  await give(U(1), 1000); await give(U(2), 1000);
  const id = bid();
  assert.deepEqual(await store.openEscrow({ id, p1: U(1), p2: U(2), stake: 500 }), { ok: true });
  assert.deepEqual([await coins(U(1)), await coins(U(2))], [500, 500]);
  assert.equal((await status(id)).status, "active");
  assert.equal(await core.ledgerSum(U(1), { reasonPrefix: "battle_stake" }), -500);
});

test("if either player can't cover the stake, NOTHING is taken and no battle exists", opts, async () => {
  await give(U(3), 1000); await give(U(4), 50);
  const id = bid();
  assert.deepEqual(await store.openEscrow({ id, p1: U(3), p2: U(4), stake: 500 }), { ok: false, short: "p2" });
  assert.deepEqual([await coins(U(3)), await coins(U(4))], [1000, 50], "p1's stake was rolled back too");
  assert.equal(await status(id), undefined);
});

test("CONCURRENCY: one player in two matches at once can only afford one stake", opts, async () => {
  await give(U(5), 600); await give(U(6), 5000); await give(U(7), 5000);
  const [a, b] = await Promise.all([
    store.openEscrow({ id: bid(), p1: U(5), p2: U(6), stake: 500 }),
    store.openEscrow({ id: bid(), p1: U(5), p2: U(7), stake: 500 }),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  assert.equal(await coins(U(5)), 100);
  const failed = [a, b].find((r) => !r.ok);
  assert.equal(failed.short, "p1");
  // the opponent of the failed match got their stake back (rolled back), the other is still in escrow
  assert.equal((await coins(U(6))) + (await coins(U(7))), 5000 * 2 - 500);
});

test("a win pays the pot minus 3% tax, once; a second settle does nothing; money is conserved", opts, async () => {
  await give(U(8), 1000); await give(U(9), 1000);
  const id = bid();
  await store.openEscrow({ id, p1: U(8), p2: U(9), stake: 500 });
  const r = await store.settleBattle(id, "p1", { rounds: 5 });
  assert.equal(r.tax, 30);
  assert.deepEqual([r.p1.coins, r.p2.coins], [470, -500], "net change for winner and loser");
  assert.deepEqual([await coins(U(8)), await coins(U(9))], [1470, 500]);
  assert.equal(2000 - 30, (await coins(U(8))) + (await coins(U(9))), "only the tax left the economy");
  assert.equal(await store.settleBattle(id, "p2"), null, "already settled");
  assert.deepEqual([await coins(U(8)), await coins(U(9))], [1470, 500]);
  const row = await status(id);
  assert.deepEqual([row.status, row.winner, Number(row.tax), row.rounds], ["done", "p1", 30, 5]);
});

test("a draw returns both stakes with no tax", opts, async () => {
  await give(U(10), 800); await give(U(11), 800);
  const id = bid();
  await store.openEscrow({ id, p1: U(10), p2: U(11), stake: 300 });
  const r = await store.settleBattle(id, "draw");
  assert.equal(r.tax, 0);
  assert.deepEqual([await coins(U(10)), await coins(U(11))], [800, 800]);
  assert.equal(r.p1.ratingChange, 0, "equal ratings, a draw moves nothing");
});

test("CONCURRENCY: ten simultaneous settles pay out exactly once", opts, async () => {
  await give(U(12), 1000); await give(U(13), 1000);
  const id = bid();
  await store.openEscrow({ id, p1: U(12), p2: U(13), stake: 1000 });
  const results = await Promise.all(Array.from({ length: 10 }, () => store.settleBattle(id, "p2")));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await coins(U(13)), 2000 - 60 + 0, "winner holds the pot minus 3%");
  assert.equal(await coins(U(12)), 0);
});

test("refunds: restore both stakes once, and can't be combined with a settle", opts, async () => {
  await give(U(14), 400); await give(U(15), 400);
  const id = bid();
  await store.openEscrow({ id, p1: U(14), p2: U(15), stake: 400 });
  assert.deepEqual([await coins(U(14)), await coins(U(15))], [0, 0]);
  assert.equal(await store.refundBattle(id), true);
  assert.equal(await store.refundBattle(id), false);
  assert.equal(await store.settleBattle(id, "p1"), null, "a refunded battle can't also pay out");
  assert.deepEqual([await coins(U(14)), await coins(U(15))], [400, 400]);
});

test("stale-battle sweep refunds only battles that have been stuck for a while", opts, async () => {
  await give(U(16), 300); await give(U(17), 300); await give(U(18), 300); await give(U(19), 300);
  const stale = bid(), fresh = bid();
  await store.openEscrow({ id: stale, p1: U(16), p2: U(17), stake: 300 });
  await store.openEscrow({ id: fresh, p1: U(18), p2: U(19), stake: 300 });
  await testPool.query("UPDATE eco_battles SET created_at = NOW() - interval '30 minutes' WHERE id = $1", [stale]);
  assert.equal(await store.sweepStaleBattles({ olderThanMs: 10 * 60_000 }), 1);
  assert.deepEqual([await coins(U(16)), await coins(U(17))], [300, 300]);
  assert.deepEqual([await coins(U(18)), await coins(U(19))], [0, 0], "a live battle is left alone");
  assert.equal((await status(stale)).status, "refunded");
  assert.equal((await status(fresh)).status, "active");
});

test("friendly battles (no stake) move no coins but still rate and reward", opts, async () => {
  await give(U(20), 100); await give(U(21), 100);
  const id = bid();
  assert.deepEqual(await store.openEscrow({ id, p1: U(20), p2: U(21), stake: 0 }), { ok: true });
  const r = await store.settleBattle(id, "p1");
  assert.deepEqual([await coins(U(20)), await coins(U(21))], [100, 100]);
  assert.deepEqual([r.p1.exp, r.p1.fame, r.p2.exp, r.p2.fame], [20, 10, 8, 0]);
  assert.equal(r.tax, 0);
});

test("ratings and records: Elo change, win streaks, and best streak", opts, async () => {
  const a = U(22), b = U(23);
  await give(a, 10); await give(b, 10);
  for (let i = 0; i < 2; i++) { const id = bid(); await store.openEscrow({ id, p1: a, p2: b, stake: 0 }); await store.settleBattle(id, "p1"); }
  const sa = await store.getStats(a), sb = await store.getStats(b);
  assert.deepEqual([sa.wins, sa.losses, sa.streak, sa.bestStreak], [2, 0, 2, 2]);
  assert.deepEqual([sb.wins, sb.losses, sb.streak], [0, 2, 0]);
  assert.ok(sa.rating > 1000 && sb.rating < 1000);
  assert.equal(sa.rating + sb.rating, 2000, "rating is zero-sum");
  const id = bid(); await store.openEscrow({ id, p1: a, p2: b, stake: 0 }); await store.settleBattle(id, "p2");
  const after = await store.getStats(a);
  assert.deepEqual([after.streak, after.bestStreak, after.losses], [0, 2, 1]);
  assert.deepEqual((await store.getStats(U(59))), { userId: U(59), wins: 0, losses: 0, draws: 0, streak: 0, bestStreak: 0, rating: 1000 }, "unknown players start at 1000");
});

test("PAIR LIMIT: after 3 battles in a day the same two players stop moving each other's rating", opts, async () => {
  const a = U(24), b = U(25);
  await give(a, 10); await give(b, 10);
  const changes = [];
  for (let i = 0; i < 5; i++) {
    const id = bid(); await store.openEscrow({ id, p1: a, p2: b, stake: 0 });
    const r = await store.settleBattle(id, "p1");
    changes.push([r.p1.ratingChange, r.p1.ratedPair]);
  }
  assert.deepEqual(changes.map(([, rated]) => rated), [true, true, true, false, false]);
  assert.deepEqual(changes.slice(3).map(([c]) => c), [0, 0]);
  assert.ok(changes[0][0] > 0);
});

test("DAILY CAP: only the first 20 battles of a day pay EXP and fame", opts, async () => {
  const a = U(26);
  await give(a, 10);
  let paid = 0, unpaid = 0;
  for (let i = 0; i < 23; i++) {
    const opp = U(27 + (i % 20));                       // different opponents, so the pair limit doesn't interfere
    await give(opp, 1);
    const id = bid(); await store.openEscrow({ id, p1: a, p2: opp, stake: 0 });
    const r = await store.settleBattle(id, "p1");
    if (r.p1.rewarded) paid++; else unpaid++;
  }
  assert.deepEqual([paid, unpaid], [20, 3]);
  assert.equal(await core.ledgerCount(a, { reason: "battle_reward" }), 20);
});

test("staked battle rewards: a win pays EXP 40 and fame 25, a loss EXP 12", opts, async () => {
  await give(U(50), 1000); await give(U(51), 1000);
  const id = bid();
  await store.openEscrow({ id, p1: U(50), p2: U(51), stake: 100 });
  const r = await store.settleBattle(id, "p1");
  assert.deepEqual([r.p1.exp, r.p1.fame, r.p2.exp, r.p2.fame], [40, 25, 12, 0]);
  const acct = await core.getAccount(U(50));
  assert.deepEqual([acct.exp, acct.fame], [40, 25]);
});
