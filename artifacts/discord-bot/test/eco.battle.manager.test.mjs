// Run with:  node --test artifacts/discord-bot/test/eco.battle.manager.test.mjs
// The live Dance Battle flow (matchmaking, rounds, timeouts, forfeits, payouts) with a manual clock,
// fake message endpoints and an in-memory store. No Discord, no database.
import test from "node:test";
import assert from "node:assert/strict";

const { createBattleManager, ROUND_MS, REVEAL_MS } = await import("../src/economy/battle/manager.js");
const { gearSummary } = await import("../src/economy/items.js");
const { ROUNDS } = await import("../src/economy/battle/engine.js");

// ─── test doubles ───────────────────────────────────────────────────────────

function makeClock() {
  let t = 1_000_000, nextId = 1; const pending = new Map();
  return {
    now: () => t,
    timers: {
      set: (fn, ms) => { const id = nextId++; pending.set(id, { at: t + ms, fn }); return id; },
      clear: (id) => { pending.delete(id); },
    },
    /** Move time forward, firing timers in order (and any they create along the way). */
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]); t = due[1].at; due[1].fn();
        for (let i = 0; i < 25; i++) await Promise.resolve();
      }
      t = end;
      for (let i = 0; i < 25; i++) await Promise.resolve();
    },
    pendingCount: () => pending.size,
  };
}

function fakeStore({ poor = null, pairCount = 0 } = {}) {
  const calls = { escrow: [], settle: [], refund: [] };
  return {
    calls,
    openEscrow: async (b) => { calls.escrow.push(b); if (poor === b.p1) return { ok: false, short: "p1" }; if (poor === b.p2) return { ok: false, short: "p2" }; return { ok: true }; },
    settleBattle: async (id, outcome, o) => {
      calls.settle.push({ id, outcome, ...o });
      const mk = (win, lose) => ({ coins: win ? 470 : lose ? -500 : 0, exp: 12, fame: win ? 25 : 0, rating: 1012, ratingChange: win ? 12 : lose ? -12 : 0, ratedPair: true, rewarded: true });
      return { p1: mk(outcome === "p1", outcome === "p2"), p2: mk(outcome === "p2", outcome === "p1"), tax: outcome === "draw" ? 0 : 30, stake: 500, pot: 1000 };
    },
    refundBattle: async (id) => { calls.refund.push(id); return true; },
    pairBattlesToday: async () => pairCount,
  };
}

const endpoint = () => {
  const log = { updates: [], removed: 0 };
  return { log, update: async (p) => { log.updates.push(p); }, remove: async () => { log.removed++; } };
};
const profile = (over = {}) => ({ level: 10, rank: "Soloist", rating: 1000, equipment: {}, gear: gearSummary({}), buffs: {}, ...over });
const entry = (userId, { stake = 500, channelId = `chan-${userId}`, guildId = `guild-${userId}`, ep = endpoint(), prof = profile() } = {}) =>
  ({ userId, name: `Dancer${userId}`, stake, channelId, guildId, endpoint: ep, profile: prof });

function rig(opts = {}) {
  const clock = makeClock();
  const store = opts.store ?? fakeStore();
  const renders = [];
  const mgr = createBattleManager({
    store, render: async (view) => { renders.push(view); return Buffer.from("png"); },
    consumeBuffs: opts.consumeBuffs, rng: opts.rng ?? (() => 0.999), timers: clock.timers, now: clock.now,
    log: { warn() {}, error() {}, log() {} },
  });
  return { clock, store, mgr, renders };
}
const last = (ep) => ep.log.updates.at(-1);
const buttons = (payload) => payload.components?.[0]?.toJSON().components ?? [];
const idOf = (payload) => buttons(payload)[0].custom_id.split(":")[1];

async function startMatch(r, { stake = 500, sameChannel = false } = {}) {
  const ea = endpoint(), eb = endpoint();
  const a = entry("A", { stake, ep: ea, channelId: "c1" });
  const b = entry("B", { stake, ep: eb, channelId: sameChannel ? "c1" : "c2" });
  assert.equal((await r.mgr.join(a)).status, "queued");
  const res = await r.mgr.join(b);
  assert.equal(res.status, "matched");
  return { ea, eb, id: res.battleId };
}

// ─── matchmaking ────────────────────────────────────────────────────────────

test("the first dancer waits, the second (from another server) is matched with them; stakes go to escrow", async () => {
  const r = rig();
  const { ea, eb, id } = await startMatch(r);
  assert.equal(r.store.calls.escrow.length, 1);
  assert.deepEqual([r.store.calls.escrow[0].p1, r.store.calls.escrow[0].p2, r.store.calls.escrow[0].stake], ["A", "B", 500]);
  for (const ep of [ea, eb]) {
    const p = last(ep);
    assert.match(p.content, /DancerA\*\* vs \*\*DancerB\*\* · .*500\*\* stake/);
    assert.equal(p.files.length, 1);
    assert.equal(p.files[0].name, "battle.png");
    assert.deepEqual(buttons(p).map((b) => b.label), ["Spin", "Leap", "Flourish"]);
    assert.ok(buttons(p).every((b) => !b.disabled), "buttons are live while a round is open");
    assert.equal(idOf(p), id);
  }
  assert.deepEqual([r.mgr.isBusy("A"), r.mgr.isBusy("B"), r.mgr.stats()], [true, true, { waiting: 0, battles: 1 }]);
});

test("dancers only match within the same stake", async () => {
  const r = rig();
  assert.equal((await r.mgr.join(entry("A", { stake: 100 }))).status, "queued");
  assert.equal((await r.mgr.join(entry("B", { stake: 500 }))).status, "queued");
  assert.equal(r.store.calls.escrow.length, 0);
  assert.equal(r.mgr.stats().waiting, 2);
});

test("you can't be in two places at once", async () => {
  const r = rig();
  await r.mgr.join(entry("A"));
  assert.equal((await r.mgr.join(entry("A"))).status, "busy");
  const m = rig();
  await startMatch(m);
  assert.equal((await m.mgr.join(entry("A", { stake: 100 }))).status, "busy");
});

test("two simultaneous joins can't both grab the same waiting opponent", async () => {
  const r = rig();
  await r.mgr.join(entry("W"));
  const results = await Promise.all([r.mgr.join(entry("X")), r.mgr.join(entry("Y"))]);
  assert.deepEqual(results.map((x) => x.status).sort(), ["matched", "queued"]);
  assert.equal(r.store.calls.escrow.length, 1);
});

test("the same pair isn't matched again for stakes once they've hit the daily limit", async () => {
  const r = rig({ store: fakeStore({ pairCount: 3 }) });
  await r.mgr.join(entry("A")); 
  assert.equal((await r.mgr.join(entry("B"))).status, "queued");
  assert.equal(r.mgr.stats().waiting, 2);
  // ...but friendly matches aren't restricted
  assert.equal((await r.mgr.join(entry("C", { stake: 0 }))).status, "queued");
  assert.equal((await r.mgr.join(entry("D", { stake: 0 }))).status, "matched");
});

test("if the joiner can't cover the stake, the waiting dancer goes back in the queue (not lost)", async () => {
  const r = rig({ store: fakeStore({ poor: "B" }) });
  const ea = endpoint(), eb = endpoint();
  await r.mgr.join(entry("A", { ep: ea }));
  assert.equal((await r.mgr.join(entry("B", { ep: eb }))).status, "short");
  assert.match(last(eb).content, /no longer have enough coins/);
  assert.equal(r.mgr.isQueued("A"), true, "A is still searching");
  assert.equal(r.mgr.isBusy("B"), false);
  assert.equal(ea.log.updates.length, 0, "A's search message was left alone");
});

test("if the waiting dancer can't cover it any more, they're dropped and the joiner keeps searching", async () => {
  const r = rig({ store: fakeStore({ poor: "A" }) });
  const ea = endpoint();
  await r.mgr.join(entry("A", { ep: ea }));
  assert.equal((await r.mgr.join(entry("B"))).status, "queued");
  assert.match(last(ea).content, /no longer have enough coins/);
  assert.equal(r.mgr.isQueued("A"), false);
  assert.equal(r.mgr.isQueued("B"), true);
});

test("a search expires after a few minutes and cancel works", async () => {
  const r = rig();
  const ea = endpoint();
  await r.mgr.join(entry("A", { ep: ea }));
  await r.clock.advance(3 * 60_000 + 1);
  assert.match(last(ea).content, /No dance partner/);
  assert.equal(r.mgr.isBusy("A"), false);

  const eb = endpoint();
  await r.mgr.join(entry("B", { ep: eb }));
  assert.equal(await r.mgr.cancel("B"), true);
  assert.match(last(eb).content, /cancelled/);
  assert.equal(await r.mgr.cancel("B"), false);
  assert.equal(r.clock.pendingCount(), 0, "no stray timers left");
});

// ─── rounds ─────────────────────────────────────────────────────────────────

test("a round resolves the moment both have answered, then the next one opens after the reveal", async () => {
  const r = rig();
  const { ea, eb, id } = await startMatch(r);
  const before = ea.log.updates.length;

  assert.deepEqual(await r.mgr.handleMove(id, "A", "spin"), { ok: true, resolved: false });
  assert.match(last(ea).content, /🔒 DancerA.*⏳ DancerB/, "shows who's locked in, never which move");
  assert.ok(!JSON.stringify(last(ea)).includes("spin"));

  assert.deepEqual(await r.mgr.handleMove(id, "B", "leap"), { ok: true, resolved: true });
  const reveal = last(ea);
  assert.ok(buttons(reveal).every((b) => b.disabled), "buttons off during the reveal");
  assert.equal(r.renders.at(-1).last.result.outcome, "a");
  assert.equal(r.renders.at(-1).b.hp, r.renders.at(-1).b.maxHp - 24);
  assert.equal(last(eb).files.length, 1);

  await r.clock.advance(REVEAL_MS);
  const next = last(ea);
  assert.ok(buttons(next).every((b) => !b.disabled), "round 2 is open");
  assert.equal(r.renders.at(-1).round, 2);
  assert.ok(ea.log.updates.length > before);
});

test("move validation: strangers, repeats, bad moves and early presses are refused", async () => {
  const r = rig();
  const { id } = await startMatch(r);
  assert.deepEqual(await r.mgr.handleMove(id, "Z", "spin"), { ok: false, reason: "not_yours" });
  assert.deepEqual(await r.mgr.handleMove(id, "A", "tickle"), { ok: false, reason: "bad_move" });
  assert.deepEqual(await r.mgr.handleMove("nope", "A", "spin"), { ok: false, reason: "over" });
  assert.equal((await r.mgr.handleMove(id, "A", "spin")).ok, true);
  assert.deepEqual(await r.mgr.handleMove(id, "A", "leap"), { ok: false, reason: "already" }, "no changing your mind");
  await r.mgr.handleMove(id, "B", "leap");
  assert.deepEqual(await r.mgr.handleMove(id, "A", "spin"), { ok: false, reason: "not_open" }, "during the reveal");
});

test("not answering in time loses the round; the timer is what closes it", async () => {
  const r = rig();
  const { id } = await startMatch(r);
  await r.mgr.handleMove(id, "A", "spin");
  await r.clock.advance(ROUND_MS + 1);
  assert.equal(r.renders.at(-1).last.result.outcome, "a");
  assert.equal(r.renders.at(-1).last.moves.b, null);
});

test("two missed rounds in a row forfeit the battle and the other dancer wins", async () => {
  const r = rig();
  const { ea, id } = await startMatch(r);
  for (let i = 0; i < 2; i++) {
    await r.mgr.handleMove(id, "A", "spin");
    await r.clock.advance(ROUND_MS + 1);
    await r.clock.advance(REVEAL_MS);
  }
  assert.equal(r.store.calls.settle.length, 1);
  assert.equal(r.store.calls.settle[0].outcome, "p1");
  assert.equal(last(ea).components.length, 0, "no buttons on the final card");
  assert.match(JSON.stringify(last(ea).embeds[0].toJSON()), /left the stage/);
  assert.deepEqual([r.mgr.isBusy("A"), r.mgr.isBusy("B")], [false, false]);
});

test("nobody dancing for two rounds ends in a draw and returns the stakes", async () => {
  const r = rig();
  await startMatch(r);
  for (let i = 0; i < 2; i++) { await r.clock.advance(ROUND_MS + 1); await r.clock.advance(REVEAL_MS); }
  assert.equal(r.store.calls.settle[0].outcome, "draw");
  assert.equal(r.mgr.stats().battles, 0);
});

test("a full battle plays to a knockout, pays out once, shows the result, and frees both players", async () => {
  const r = rig();
  const { ea, eb, id } = await startMatch(r);
  let rounds = 0;
  while (r.mgr.battleOf("A") && rounds < 20) {
    rounds++;
    await r.mgr.handleMove(id, "A", "spin");
    await r.mgr.handleMove(id, "B", "leap");     // A wins every round
    await r.clock.advance(REVEAL_MS);
  }
  assert.ok(rounds <= ROUNDS);
  assert.equal(r.store.calls.settle.length, 1);
  assert.equal(r.store.calls.settle[0].outcome, "p1");
  assert.ok(r.store.calls.settle[0].rounds >= 1);
  for (const ep of [ea, eb]) {
    const final = last(ep);
    assert.equal(final.components.length, 0);
    const text = JSON.stringify(final.embeds[0].toJSON());
    assert.match(text, /Final/);
    assert.match(text, /\+470 💠/);
    assert.match(text, /3% tax/);
  }
  const endView = r.renders.at(-1).end;
  assert.equal(endView.winner, "a");
  assert.match(endView.lineA, /\+470 COINS/);
  assert.equal(r.clock.pendingCount(), 0);
  assert.deepEqual(r.mgr.stats(), { waiting: 0, battles: 0 });
});

test("dancers in the same channel share one message", async () => {
  const r = rig();
  const { ea, eb } = await startMatch(r, { sameChannel: true });
  assert.equal(eb.log.removed, 1, "the second message is removed");
  assert.equal(ea.log.updates.length > 0, true);
  assert.equal(eb.log.updates.length, 0);
});

test("battle potions are used up at the start and change the dancers", async () => {
  const used = [];
  const r = rig({ consumeBuffs: async (userId, flags) => { used.push([userId, flags]); return { spotlight: Boolean(flags.spotlight), tonic: Boolean(flags.tonic) }; } });
  const a = entry("A", { prof: profile({ buffs: { tonic: true } }) });
  await r.mgr.join(a);
  await r.mgr.join(entry("B"));
  assert.deepEqual(used.map(([u]) => u).sort(), ["A", "B"]);
  assert.equal(r.renders[0].a.maxHp, r.renders[0].b.maxHp + 12);
});

// ─── when things go wrong ───────────────────────────────────────────────────

test("if the card can't be drawn mid-battle the stakes are refunded and both players are freed", async () => {
  const r = rig();
  const ea = endpoint(), eb = endpoint();
  await r.mgr.join(entry("A", { ep: ea, channelId: "c1" }));
  let boom = false;
  const failing = createBattleManager({
    store: r.store, render: async () => { if (boom) throw new Error("canvas exploded"); return Buffer.from("png"); },
    timers: r.clock.timers, now: r.clock.now, rng: () => 0.999, log: { warn() {}, error() {}, log() {} },
  });
  await failing.join(entry("P", { ep: ea, channelId: "c1" }));
  const res = await failing.join(entry("Q", { ep: eb, channelId: "c2" }));
  boom = true;
  await failing.handleMove(res.battleId, "P", "spin");
  await failing.handleMove(res.battleId, "Q", "leap");
  assert.equal(r.store.calls.refund.length, 1);
  assert.match(last(ea).content, /battle was cancelled/);
  assert.deepEqual([failing.isBusy("P"), failing.isBusy("Q")], [false, false]);
});

test("if only the FINAL card fails to draw, the result still stands (no refund) and players are freed", async () => {
  const r = rig();
  let failFinal = false;
  const mgr = createBattleManager({
    store: r.store, render: async (v) => { if (v.end && failFinal) throw new Error("no canvas"); return Buffer.from("png"); },
    timers: r.clock.timers, now: r.clock.now, rng: () => 0.999, log: { warn() {}, error() {}, log() {} },
  });
  const ea = endpoint(), eb = endpoint();
  await mgr.join(entry("A", { ep: ea, channelId: "c1" }));
  const { battleId } = await mgr.join(entry("B", { ep: eb, channelId: "c2" }));
  failFinal = true;
  for (let i = 0; i < 12 && mgr.battleOf("A"); i++) {
    await mgr.handleMove(battleId, "A", "spin"); await mgr.handleMove(battleId, "B", "leap"); await r.clock.advance(REVEAL_MS);
  }
  assert.equal(r.store.calls.settle.length, 1);
  assert.equal(r.store.calls.refund.length, 0, "never refund after paying out");
  assert.match(last(ea).content, /DancerA\*\* wins/);
  assert.deepEqual([mgr.isBusy("A"), mgr.isBusy("B")], [false, false]);
});

test("shutting down refunds every battle in progress and tells the players", async () => {
  const r = rig();
  const { ea, eb } = await startMatch(r);
  await r.mgr.shutdown();
  assert.equal(r.store.calls.refund.length, 1);
  assert.match(last(ea).content, /cancelled/);
  assert.match(last(eb).content, /cancelled/);
  assert.deepEqual([r.mgr.isBusy("A"), r.mgr.isBusy("B")], [false, false]);
  assert.equal(r.clock.pendingCount(), 0);
});
