// Run with:  ECO_TEST_DATABASE_URL=postgres://... node --test artifacts/discord-bot/test/eco.commands.test.mjs
// The economy, gambling, battle and loadout COMMANDS end to end: real command code, real SQL on a
// real Postgres, fake Discord interactions. Skipped unless ECO_TEST_DATABASE_URL is set.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

const URL = process.env.ECO_TEST_DATABASE_URL;
const opts = { skip: URL ? false : "set ECO_TEST_DATABASE_URL to run the command tests" };

let testPool, core, economy, gambling, battle, loadout;
const U = (n) => `95000000000000${String(n).padStart(4, "0")}`;
const USERS = Array.from({ length: 80 }, (_, i) => U(i));
const OLD_ACCOUNT = Date.now() - 400 * 86_400_000;

before(async () => {
  if (!URL) return;
  process.env.DATABASE_URL = URL;
  testPool = new pg.Pool({ connectionString: URL, max: 25 });
  const base = await import("../src/db/index.js");
  base.pool.query = (...a) => testPool.query(...a);
  base.pool.connect = () => testPool.connect();
  await testPool.query("CREATE TABLE IF NOT EXISTS guild_settings (guild_id VARCHAR(50) PRIMARY KEY)");
  core = await import("../src/economy/core.js");
  await base.ensureTables();
  economy = await import("../src/commands/economy.js");
  gambling = await import("../src/commands/gambling.js");
  battle = await import("../src/commands/battle.js");
  loadout = await import("../src/commands/loadout.js");
  await clean();
});
after(async () => { if (!URL) return; await clean(); await testPool.end(); });

async function clean() {
  for (const t of ["economy_users", "eco_ledger", "eco_inventory", "eco_equipment", "eco_buffs", "eco_cooldowns", "eco_battle_stats"]) {
    await testPool.query(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [USERS]);
  }
  await testPool.query("DELETE FROM eco_battles WHERE p1 = ANY($1) OR p2 = ANY($1)", [USERS]);
}

// ─── fake interactions ──────────────────────────────────────────────────────

function ix(sub, n, { options = {}, level = null, accountCreated = OLD_ACCOUNT, channelId = `chan-${n}`, guildId = `guild-${n}` } = {}) {
  const calls = { reply: [], editReply: [], followUp: [], deferred: 0, deleted: 0, respond: [] };
  const user = { id: U(n), username: `user${n}`, displayName: `User${n}`, bot: false, createdTimestamp: accountCreated, displayAvatarURL: () => "https://cdn/x.png" };
  const message = { createMessageComponentCollector: () => ({ on() {} }) };
  const out = {
    calls, user, guildId, channelId, customId: options.customId,
    member: { displayName: `User${n}` }, guild: { id: guildId, name: "G", members: { cache: new Map(), fetch: async () => new Map() }, memberCount: 1 },
    options: {
      getSubcommand: () => sub,
      getString: (k) => options[k] ?? null, getInteger: (k) => options[k] ?? null, getUser: (k) => options[k] ?? null,
      getFocused: (full) => (full ? { name: options.focusedName ?? "item", value: options.focused ?? "" } : (options.focused ?? "")),
    },
    reply: async (x) => { calls.reply.push(x); return message; },
    editReply: async (x) => { calls.editReply.push(x); return message; },
    deferReply: async () => { calls.deferred++; },
    followUp: async (x) => { calls.followUp.push(x); },
    deleteReply: async () => { calls.deleted++; },
    deferUpdate: async () => {},
    respond: async (x) => { calls.respond.push(x); },
  };
  return out;
}
const said = (i) => [...i.calls.reply, ...i.calls.editReply, ...i.calls.followUp].map((x) => (typeof x === "string" ? x : `${x.content ?? ""} ${JSON.stringify(x.embeds?.map((e) => e.toJSON?.() ?? e) ?? "")}`)).join(" | ");
const run = async (cmd, sub, n, o) => { const i = ix(sub, n, o); await cmd.execute(i); return i; };
const acct = (n) => core.getAccount(U(n));
const give = (n, coins, extra = {}) => core.applyDelta(U(n), { coins, ...extra }, { reason: "test_setup" });
const withRandom = async (value, fn) => { const real = Math.random; Math.random = () => value; try { return await fn(); } finally { Math.random = real; } };

// ─── economy ────────────────────────────────────────────────────────────────

test("daily: pays once and then shows the cooldown; 20 simultaneous /daily pay exactly once", opts, async () => {
  const first = await run(economy, "daily", 1);
  assert.match(said(first), /Daily Theater Reward/);
  const again = await run(economy, "daily", 1);
  assert.match(said(again), /resets in/);
  assert.equal(await core.ledgerCount(U(1), { reason: "daily" }), 3, "one claim = coins + credits + exp rows");

  const results = await Promise.all(Array.from({ length: 20 }, () => run(economy, "daily", 2)));
  assert.equal(results.filter((i) => /Daily Theater Reward/.test(said(i))).length, 1);
  assert.equal(await core.ledgerCount(U(2), { reason: "daily" }), 3);
});

test("perform: 15 simultaneous /perform pay once (was: could pay many times)", opts, async () => {
  const results = await Promise.all(Array.from({ length: 15 }, () => run(economy, "perform", 3)));
  assert.equal(results.filter((i) => /Performance Complete/.test(said(i))).length, 1);
  assert.equal(results.filter((i) => /Rest before performing/.test(said(i))).length, 14);
  assert.equal(await core.ledgerCount(U(3), { reason: "perform" }), 4, "coins, credits, fame, exp");
});

test("perform rewards (fixed dice): coins 80, credits 8, fame 15, EXP 30", opts, async () => {
  await withRandom(0, () => run(economy, "perform", 4));
  const a = await acct(4);
  assert.deepEqual([a.coins, a.theater_credits, a.fame, a.exp], [80, 8, 15, 30]);
});

test("Grace Blessing: an unused one in the inventory still doubles the next perform (as before) and is used up", opts, async () => {
  await core.addItem(U(5), "grace_blessing", 1);
  await withRandom(0, () => run(economy, "perform", 5));
  const a = await acct(5);
  assert.deepEqual([a.coins, a.theater_credits, a.fame, a.exp], [160, 16, 30, 30]);
  assert.deepEqual(await core.getInventory(U(5)), {});
});

test("/economy use activates a consumable; Moonlit boosts EXP 20%, Curtain Call doubles fame, and they show in the reply", opts, async () => {
  await core.addItem(U(6), "moonlit_applause", 1); await core.addItem(U(6), "curtain_call", 1);
  assert.match(said(await run(economy, "use", 6, { options: { item: "moonlit_applause" } })), /is active/);
  await run(economy, "use", 6, { options: { item: "curtain_call" } });
  assert.deepEqual(await core.getInventory(U(6)), {});
  const perf = await withRandom(0, () => run(economy, "perform", 6));
  const a = await acct(6);
  assert.deepEqual([a.fame, a.exp], [30, 36], "fame x2, EXP x1.2");
  assert.match(said(perf), /Curtain Call/);
  assert.match(said(perf), /Moonlit/);
});

test("Grace Blessing used with /economy use is a one-time charge", opts, async () => {
  await core.addItem(U(7), "grace_blessing", 1);
  await run(economy, "use", 7, { options: { item: "grace_blessing" } });
  assert.ok((await core.getActiveBuffs(U(7))).grace);
  await withRandom(0, () => run(economy, "perform", 7));
  assert.equal((await acct(7)).coins, 160);
  assert.equal((await core.getActiveBuffs(U(7))).grace, undefined, "charge spent");
});

test("/economy use refuses gear, things you don't have, and unknown items", opts, async () => {
  assert.match(said(await run(economy, "use", 8, { options: { item: "grace_blessing" } })), /don't have/);
  assert.match(said(await run(economy, "use", 8, { options: { item: "golden_prop" } })), /gear/);
  assert.match(said(await run(economy, "use", 8, { options: { item: "banana" } })), /not found/);
});

test("buying: takes the money, adds the item, refuses when short, and never charges twice for gear", opts, async () => {
  await give(9, 600);
  const short = await run(economy, "buy", 9, { options: { item: "moonlit_applause" } });          // 1,000
  assert.match(said(short), /Need 1,000/);
  assert.equal((await acct(9)).coins, 600);
  const ok = await run(economy, "buy", 9, { options: { item: "grace_blessing" } });               // 500
  assert.match(said(ok), /You bought/);
  assert.deepEqual([(await acct(9)).coins, await core.countItem(U(9), "grace_blessing")], [100, 1]);

  await give(9, 2000);
  await run(economy, "buy", 9, { options: { item: "silk_fan" } });
  const again = await run(economy, "buy", 9, { options: { item: "silk_fan" } });
  assert.match(said(again), /already own/);
  assert.equal((await acct(9)).coins, 100 + 2000 - 1000, "no second charge");
});

test("buying with Theater Credits works too", opts, async () => {
  await core.applyDelta(U(10), { theater_credits: 100 }, { reason: "test_setup" });
  assert.match(said(await run(economy, "buy", 10, { options: { item: "grace_blessing", currency: "theater_credits" } })), /You bought/);
  assert.equal((await acct(10)).theater_credits, 50);
});

test("CONCURRENCY: 10 simultaneous buys with money for 3 -> exactly 3 succeed, never negative", opts, async () => {
  await give(11, 1500);
  const results = await Promise.all(Array.from({ length: 10 }, () => run(economy, "buy", 11, { options: { item: "grace_blessing" } })));
  assert.equal(results.filter((i) => /You bought/.test(said(i))).length, 3);
  assert.deepEqual([(await acct(11)).coins, await core.countItem(U(11), "grace_blessing")], [0, 3]);
});

test("autocomplete: buy lists shop items; use lists only consumables you own", opts, async () => {
  const buy = ix("buy", 12, { options: { focused: "silk" } });
  await economy.autocomplete(buy);
  assert.deepEqual(buy.calls.respond[0].map((c) => c.value), ["zubayr_silk", "silk_fan"].sort((a, b) => a.localeCompare(b)).sort((a, b) => buy.calls.respond[0].findIndex((c) => c.value === a) - buy.calls.respond[0].findIndex((c) => c.value === b)));
  await core.addItem(U(12), "lotus_tonic", 1); await core.addItem(U(12), "silk_fan", 1);
  const use = ix("use", 12, { options: { focused: "" } });
  await economy.autocomplete(use);
  assert.deepEqual(use.calls.respond[0].map((c) => c.value), ["lotus_tonic"]);
});

test("inventory command reads the NEW table and marks worn items", opts, async () => {
  await core.addItem(U(13), "silk_fan", 1); await core.addItem(U(13), "grace_blessing", 2);
  await core.equipItem(U(13), "prop", "silk_fan");
  const text = said(await run(economy, "inventory", 13));
  assert.match(text, /Silk Fan ✅/);
  assert.match(text, /Grace Blessing.*×2/);
});

test("transfer: tax, minimum level, account age, self, daily cap, and funds are all enforced", opts, async () => {
  // level 1 sender is refused
  await give(14, 5000);
  assert.match(said(await run(economy, "transfer", 14, { options: { user: ix("x", 15).user, amount: 100 } })), /level 5/);
  // level 5+ sender
  await core.applyDelta(U(14), { exp: 1800 }, { reason: "test_setup" });
  assert.equal((await acct(14)).level, 6);
  const ok = await run(economy, "transfer", 14, { options: { user: ix("x", 15).user, amount: 1000 } });
  assert.match(said(ok), /950/);
  assert.deepEqual([(await acct(14)).coins, (await acct(15)).coins], [4000, 950]);
  // young Discord account
  await give(16, 500); await core.applyDelta(U(16), { exp: 1800 }, { reason: "test_setup" });
  assert.match(said(await run(economy, "transfer", 16, { accountCreated: Date.now() - 86_400_000, options: { user: ix("x", 15).user, amount: 10 } })), /under \*\*7 days/);
  // self + bot
  assert.match(said(await run(economy, "transfer", 14, { options: { user: ix("x", 14).user, amount: 10 } })), /yourself/);
  assert.match(said(await run(economy, "transfer", 14, { options: { user: { id: "bot", bot: true }, amount: 10 } })), /bot/);
  // daily cap: level 6 -> 2,000 + 6 x 500 = 5,000; already sent 1,000
  await give(14, 100000);
  assert.match(said(await run(economy, "transfer", 14, { options: { user: ix("x", 15).user, amount: 4500 } })), /daily sending limit/);
  assert.match(said(await run(economy, "transfer", 14, { options: { user: ix("x", 15).user, amount: 4000 } })), /sent to/);
  // can't send what you don't have
  await give(17, 50); await core.applyDelta(U(17), { exp: 1800 }, { reason: "test_setup" });
  assert.match(said(await run(economy, "transfer", 17, { options: { user: ix("x", 15).user, amount: 60 } })), /only have/);
});

test("leaderboard: 'this server' only lists this server's members; global lists everyone", opts, async () => {
  for (const [n, c] of [[20, 900], [21, 700], [22, 500]]) await give(n, c);
  const guildMembers = new Map([[U(20), {}], [U(22), {}]]);                       // user 21 is in a different server
  const server = ix("leaderboard", 20, { options: { type: "coins", scope: "server" } });
  server.guild.members.cache = guildMembers; server.guild.memberCount = 2;
  await economy.execute(server);
  const serverText = said(server);
  assert.ok(serverText.includes(U(20)) && serverText.includes(U(22)));
  assert.ok(!serverText.includes(U(21)), "a stranger from another server is not shown");

  const global = ix("leaderboard", 20, { options: { type: "coins", scope: "global" } });
  await economy.execute(global);
  assert.ok(said(global).includes(U(21)));
});

test("weekly leaderboard ranks what was EARNED, ignoring transfers", opts, async () => {
  await core.applyDelta(U(23), { coins: 300 }, { reason: "perform" });
  await core.applyDelta(U(24), { coins: 5000 }, { reason: "transfer_in" });          // not earned
  const weekly = ix("leaderboard", 23, { options: { type: "coins", scope: "global", period: "weekly" } });
  await economy.execute(weekly);
  const t = said(weekly);
  assert.ok(t.includes(U(23)));
  assert.ok(!t.includes(U(24)));
});

test("shop shows a picture of the shelf plus an item list, for both shelves", opts, async () => {
  for (const shelf of ["consumables", "gear"]) {
    const i = await run(economy, "shop", 25, { options: { shelf } });
    const payload = i.calls.editReply[0];
    assert.equal(payload.files.length, 1);
    assert.equal(payload.files[0].name, "shelf.png");
    assert.ok(payload.files[0].attachment.length > 5000, "a real PNG");
    assert.equal(payload.embeds[0].toJSON().image.url, "attachment://shelf.png");
  }
});

test("chat XP shares the same atomic path: level-ups report once and credits follow", opts, async () => {
  const r1 = await core.applyDelta(U(26), { exp: 99 }, { reason: "chat" });
  const r2 = await core.applyDelta(U(26), { exp: 1 }, { reason: "chat" });
  assert.equal(r1.levelUp, null);
  assert.equal(r2.levelUp.to, 2);
});

// ─── gambling ───────────────────────────────────────────────────────────────

test("gambling: pure games pay the documented returns (flip 95%, slots 86%, roulette ~97%)", opts, async () => {
  const N = 300_000; let flip = 0, slots = 0, red = 0, green = 0;
  let seed = 4242; const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < N; i++) { flip += gambling.playFlip(100, "heads", rng).payout; slots += gambling.playSlots(100, rng).payout; red += gambling.playRoulette(100, "red", rng).payout; green += gambling.playRoulette(100, "green", rng).payout; }
  const pct = (x) => (x / (N * 100)) * 100;
  assert.ok(Math.abs(pct(flip) - 95) < 1.2, `flip ${pct(flip)}`);
  assert.ok(Math.abs(pct(slots) - 86) < 2.5, `slots ${pct(slots)}`);
  assert.ok(Math.abs(pct(red) - 97.3) < 1.2, `red ${pct(red)}`);
  assert.ok(Math.abs(pct(green) - 97.3) < 5, `green ${pct(green)}`);
  assert.equal(gambling.playFlip(100, "heads", () => 0.1).payout, 190);
  assert.equal(gambling.playFlip(100, "heads", () => 0.9).payout, 0);
  assert.equal(gambling.playRoulette(10, "green", () => 0).payout, 360);
});

test("gambling: a bet is taken and paid atomically, with ledger rows", opts, async () => {
  await give(30, 10_000);
  await withRandom(0.1, () => run(gambling, "bet", 30, { options: { amount: 100, side: "heads" } }));       // 0.1 -> heads -> win
  assert.equal((await acct(30)).coins, 10_000 - 100 + 190);
  assert.equal(await core.ledgerSum(U(30), { reasonPrefix: "gamble_bet" }), -100);
  assert.equal(await core.ledgerSum(U(30), { reasonPrefix: "gamble_win" }), 190);
});

test("gambling: one shared cooldown across every game, and a refused bet doesn't cost you the wait", opts, async () => {
  await give(31, 10_000);
  await withRandom(0.9, () => run(gambling, "bet", 31, { options: { amount: 100, side: "heads" } }));
  const slots = await run(gambling, "slots", 31, { options: { amount: 100 } });
  assert.match(said(slots), /Cooldown/);

  await give(32, 100);                                                       // can't bet more than half
  const tooBig = await run(gambling, "bet", 32, { options: { amount: 90, side: "heads" } });
  assert.match(said(tooBig), /at most \*\*50%\*\*/);
  assert.equal((await acct(32)).coins, 100);
  const small = await run(gambling, "bet", 32, { options: { amount: 20, side: "heads" } });
  assert.doesNotMatch(said(small), /Cooldown/, "the refused bet gave the cooldown back");
});

test("gambling: not enough coins, and the daily loss cap", opts, async () => {
  await give(33, 5);
  assert.match(said(await run(gambling, "bet", 33, { options: { amount: 10, side: "tails" } })), /Not enough/);

  await give(34, 100_000);
  await core.applyDelta(U(34), { coins: -24_950 }, { reason: "gamble_bet" });
  const over = await run(gambling, "bet", 34, { options: { amount: 100, side: "heads" } });
  assert.match(said(over), /Daily loss limit/);
  const under = await run(gambling, "bet", 34, { options: { amount: 50, side: "heads" } });
  assert.doesNotMatch(said(under), /Daily loss limit/);
});

test("gambling: self-exclusion locks you out and can't be shortened", opts, async () => {
  await give(35, 1000);
  assert.match(said(await run(gambling, "lock", 35, { options: { days: 7 } })), /locked out/);
  assert.match(said(await run(gambling, "bet", 35, { options: { amount: 20, side: "heads" } })), /locked yourself out/);
  assert.match(said(await run(gambling, "lock", 35, { options: { days: 1 } })), /locked out/);
  assert.match(said(await run(gambling, "slots", 35, { options: { amount: 20 } })), /locked yourself out/, "a shorter lock can't undo a longer one");
  assert.equal((await acct(35)).coins, 1000);
});

test("CONCURRENCY: ten simultaneous bets from one player -> only one is played", opts, async () => {
  await give(36, 100_000);
  const results = await Promise.all(Array.from({ length: 10 }, () => run(gambling, "bet", 36, { options: { amount: 100, side: "heads" } })));
  const played = results.filter((i) => /You Won|You Lost/.test(said(i))).length;
  assert.equal(played, 1);
  assert.equal(await core.ledgerCount(U(36), { reason: "gamble_bet" }), 1);
});

// ─── dance battle command ───────────────────────────────────────────────────

const levelUp = (n, exp = 1800) => core.applyDelta(U(n), { exp }, { reason: "test_setup" });

test("/battle queue: friendly matches are open to everyone", opts, async () => {
  const i = await run(battle, "queue", 40);
  assert.equal(i.calls.deferred, 1);
  assert.match(JSON.stringify(i.calls.editReply[0].embeds[0].toJSON()), /Looking for a dance partner/);
  assert.equal(battle.manager.isQueued(U(40)), true);
  assert.match(said(await run(battle, "queue", 40)), /already searching/);
  assert.match(said(await run(battle, "cancel", 40)), /cancelled/);
  assert.equal(battle.manager.isBusy(U(40)), false);
});

test("/battle queue: staked battles need level 5, an older account, enough coins, and at most half your balance", opts, async () => {
  await give(41, 10_000);
  assert.match(said(await run(battle, "queue", 41, { options: { stake: 500 } })), /unlock at \*\*level 5/);
  await levelUp(41);
  assert.match(said(await run(battle, "queue", 41, { accountCreated: Date.now() - 86_400_000, options: { stake: 500 } })), /under \*\*7 days/);
  assert.match(said(await run(battle, "queue", 41, { options: { stake: 10000 } })), /at most \*\*50%\*\*/);
  await give(42, 50); await levelUp(42);
  assert.match(said(await run(battle, "queue", 42, { options: { stake: 100 } })), /need \*\*100\*\*/);
  assert.equal(battle.manager.isBusy(U(41)), false, "refusals never leave you queued");
});

test("/battle queue: the self-exclusion lock also blocks staked battles but not friendlies", opts, async () => {
  await give(43, 10_000); await levelUp(43);
  await run(gambling, "lock", 43, { options: { days: 3 } });
  assert.match(said(await run(battle, "queue", 43, { options: { stake: 100 } })), /locked yourself out/);
  const friendly = await run(battle, "queue", 43);
  assert.equal(friendly.calls.deferred, 1);
  await battle.manager.cancel(U(43));
});

test("/battle queue: queue cooldown stops rapid re-queueing", opts, async () => {
  await run(battle, "queue", 44);
  await battle.manager.cancel(U(44));
  assert.match(said(await run(battle, "queue", 44)), /Catch your breath/);
});

test("END TO END: two dancers on different servers queue for a stake, dance, and the winner is paid", opts, async () => {
  for (const n of [50, 51]) { await give(n, 2000); await levelUp(n); }
  const a = await run(battle, "queue", 50, { options: { stake: 500 }, guildId: "guild-A", channelId: "chan-A" });
  const b = await run(battle, "queue", 51, { options: { stake: 500 }, guildId: "guild-B", channelId: "chan-B" });

  assert.deepEqual([(await acct(50)).coins, (await acct(51)).coins], [1500, 1500], "both stakes are in escrow");
  const lastA = a.calls.editReply.at(-1), lastB = b.calls.editReply.at(-1);
  for (const p of [lastA, lastB]) { assert.equal(p.files[0].name, "battle.png"); assert.match(p.content, /User50\*\* vs \*\*User51/); }
  const battleId = lastA.components[0].toJSON().components[0].custom_id.split(":")[1];

  const press = (n, move) => { const i = ix("x", n, { options: { customId: `bt:${battleId}:${move}` } }); return battle.handleBattleButton(i).then(() => i); };
  const stranger = await press(60, "spin");
  assert.match(said(stranger), /isn't your battle/);

  for (let r = 0; r < 12 && battle.manager.battleOf(U(50)); r++) {
    await press(50, "spin"); await press(51, "leap");                        // 50 wins every round
    await new Promise((res) => setTimeout(res, 3100));                        // the reveal pause between rounds
  }
  assert.equal(battle.manager.battleOf(U(50)), null, "battle finished");
  assert.deepEqual([(await acct(50)).coins, (await acct(51)).coins], [1500 + 970, 1500], "winner: pot 1000 minus 3% tax = 970");
  assert.match(JSON.stringify(a.calls.editReply.at(-1).embeds[0].toJSON()), /Final/);
  const st = await (await import("../src/economy/battle/store.js")).getStats(U(50));
  assert.deepEqual([st.wins, st.rating > 1000], [1, true]);
});

test("/battle stats and /battle rules answer; unknown dancers start at rating 1000", opts, async () => {
  assert.match(said(await run(battle, "stats", 61)), /No battles yet/);
  const rules = await run(battle, "rules", 61);
  assert.match(said(rules), /Spin|Leap|Flourish/);
  assert.match(said(rules), /WrioDrocher415/);
});

// ─── loadout ────────────────────────────────────────────────────────────────

test("/loadout shows the dancer card; with no gear it points you to the shop", opts, async () => {
  const i = await run(loadout, "x", 70);
  const payload = i.calls.editReply[0];
  assert.equal(payload.files[0].name, "loadout.png");
  assert.match(JSON.stringify(payload.embeds[0].toJSON()), /don't own any gear/);
  assert.equal(payload.components.length, 0);
});

test("/loadout: owners get a select per slot, equipping updates the card, and you can only wear what you own", opts, async () => {
  await core.addItem(U(71), "lotus_circlet", 1); await core.addItem(U(71), "sunlit_tiara", 1); await core.addItem(U(71), "golden_prop", 1);
  let collect;
  const i = ix("x", 71);
  i.editReply = async (x) => { i.calls.editReply.push(x); return { createMessageComponentCollector: () => ({ on: (ev, fn) => { if (ev === "collect") collect = fn; } }) }; };
  await loadout.execute(i);
  const first = i.calls.editReply[0];
  assert.equal(first.components.length, 4);
  const headMenu = first.components[0].toJSON().components[0];
  assert.deepEqual(headMenu.options.map((o) => o.value), ["none", "sunlit_tiara", "lotus_circlet"], "rarest first, 'Nothing' on top");

  const select = (slot, value) => { const s = { user: i.user, customId: `lo:${slot}`, values: [value], calls: [], update: async (p) => { s.calls.push(["update", p]); }, reply: async (p) => { s.calls.push(["reply", p]); }, deferUpdate: async () => {} }; return s; };
  const s1 = select("head", "sunlit_tiara"); await collect(s1);
  assert.deepEqual(await core.getEquipment(U(71)), { head: "sunlit_tiara" });
  assert.equal(s1.calls[0][0], "update");
  assert.match(s1.calls[0][1].components[0].toJSON().components[0].placeholder, /Sunlit Tiara/);

  const s2 = select("prop", "golden_prop"); await collect(s2);
  assert.deepEqual(await core.getEquipment(U(71)), { head: "sunlit_tiara", prop: "golden_prop" });

  const s3 = select("outfit", "costume_nilou"); await collect(s3);                // not owned
  assert.equal(s3.calls[0][0], "reply");
  assert.match(s3.calls[0][1].content, /don't own/);
  const s4 = select("head", "golden_prop"); await collect(s4);                    // wrong slot
  assert.equal(s4.calls[0][0], "reply");
  assert.deepEqual(await core.getEquipment(U(71)), { head: "sunlit_tiara", prop: "golden_prop" });

  const s5 = select("head", "none"); await collect(s5);
  assert.deepEqual(await core.getEquipment(U(71)), { prop: "golden_prop" });
});

test("/loadout on someone else is look-only", opts, async () => {
  await core.addItem(U(72), "silk_fan", 1);
  const i = await run(loadout, "x", 73, { options: { user: ix("x", 72).user } });
  assert.equal(i.calls.editReply[0].components.length, 0);
});
