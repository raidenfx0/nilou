/**
 * Live Dance Battles: matchmaking across servers, the round loop, and settling the money.
 *
 * Each player keeps their own message (in their own server and channel) that the bot edits as the
 * battle goes on, so dancers in different servers see the same battle. Players pick a move with the
 * buttons; the card only shows what happened once both have answered (or time runs out).
 *
 * Everything outside the rules is injected (`store`, `render`, `ui`, timers, clock), which is what
 * lets the whole flow be tested without Discord.
 */
import { randomUUID } from "node:crypto";
import { buildFighter, resolveRound, battleStatus, MOVES, ROUNDS } from "./engine.js";
import { PAIR_LIMIT } from "./store.js";
import * as realUi from "./ui.js";

export const ROUND_MS = 20_000;
export const REVEAL_MS = 3_000;
export const QUEUE_TIMEOUT_MS = 3 * 60_000;

/**
 * An endpoint is how the manager talks to one player's message:
 *   { update(payload): Promise, remove(): Promise }
 * A profile is what the command layer knows about the player:
 *   { name, level, rank, rating, equipment, gear: {stats, perks}, buffs: { spotlight, tonic } }
 */
export function createBattleManager({
  store,
  render,
  ui = realUi,
  consumeBuffs = async () => ({}),
  rng = Math.random,
  timers = { set: setTimeout, clear: clearTimeout },
  now = Date.now,
  log = console,
  roundMs = ROUND_MS,
  revealMs = REVEAL_MS,
  queueTimeoutMs = QUEUE_TIMEOUT_MS,
} = {}) {
  const queues = new Map();      // stake -> [entry]
  const waiting = new Map();     // userId -> entry (in a queue)
  const inBattle = new Map();    // userId -> battle
  const battles = new Map();     // id -> battle
  const locks = new Map();       // stake -> promise chain, so two joins can't both grab the same opponent

  const busy = (userId) => waiting.has(userId) || inBattle.has(userId);
  const safe = async (fn, what) => { try { return await fn(); } catch (err) { log.warn?.(`⚠️ Dance battle: ${what} failed: ${err?.message || err}`); return null; } };

  async function withLock(key, fn) {
    const prev = locks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    locks.set(key, next.catch(() => {}));
    return next;
  }

  // ── talking to the players' messages ──────────────────────────────────────

  async function broadcast(battle, payload) {
    await Promise.all(battle.targets.map((side) =>
      safe(() => battle.sides[side].endpoint.update(payload), `editing ${battle.sides[side].name}'s message`)));
  }

  const viewOf = (battle, extra = {}) => {
    const mk = (side) => ({ ...battle.sides[side].profile, name: battle.sides[side].name, ...battle.fighters[side], equipment: battle.sides[side].profile.equipment });
    return { a: mk("a"), b: mk("b"), round: battle.round, rounds: ROUNDS, seed: battle.id, last: null, end: null, ...extra };
  };

  const statusLine = (battle) => {
    const part = (side) => `${battle.moves[side] ? "🔒" : "⏳"} ${battle.sides[side].name}`;
    return `${part("a")} · ${part("b")}`;
  };

  // ── the round loop ────────────────────────────────────────────────────────

  async function promptRound(battle) {
    if (battle.phase === "done") return;
    battle.round++;
    battle.moves = { a: null, b: null };
    battle.phase = "picking";
    battle.deadline = now() + roundMs;
    const png = await render(viewOf(battle));
    await broadcast(battle, ui.battlePayload(battle, png, {
      buttons: "on",
      lines: [`**Round ${battle.round}/${ROUNDS}** · pick your move, ends <t:${Math.ceil(battle.deadline / 1000)}:R>`, `-# ${statusLine(battle)}`],
    }));
    battle.timer = timers.set(() => { void resolve(battle); }, roundMs);
  }

  /** Both dancers answered (or time ran out): play the round. */
  async function resolve(battle) {
    if (battle.phase !== "picking") return;
    battle.phase = "revealing";
    timers.clear(battle.timer);
    try {
      const out = resolveRound(battle.fighters.a, battle.fighters.b, battle.moves, rng);
      battle.fighters = { a: out.a, b: out.b };
      battle.last = { moves: { ...battle.moves }, result: out.result };
      const status = battleStatus(out.a, out.b, battle.round);
      if (status.over) return await finish(battle, status);

      const png = await render(viewOf(battle, { last: battle.last }));
      await broadcast(battle, ui.battlePayload(battle, png, { buttons: "off", lines: [`**Round ${battle.round}/${ROUNDS}** result`] }));
      battle.timer = timers.set(() => { void promptRound(battle).catch((err) => abort(battle, err)); }, revealMs);
    } catch (err) {
      await abort(battle, err);
    }
  }

  const describe = (r) => {
    const parts = [];
    if (r.coins) parts.push(`${r.coins > 0 ? "+" : "-"}${Math.abs(r.coins).toLocaleString()} COINS`);
    if (r.ratedPair && r.ratingChange) parts.push(`${r.ratingChange > 0 ? "+" : "-"}${Math.abs(r.ratingChange)}`);
    return parts.join(" · ");
  };

  async function finish(battle, status) {
    battle.phase = "done";
    timers.clear(battle.timer);
    const outcome = status.winner === "a" ? "p1" : status.winner === "b" ? "p2" : "draw";
    const settled = await store.settleBattle(battle.id, outcome, { rounds: battle.round, now: now() });
    battle.settled = true;                       // money is final from here on: never refund after this

    const lines = { a: "", b: "" };
    const notes = [];
    if (settled) {
      for (const side of ["a", "b"]) {
        const r = settled[side === "a" ? "p1" : "p2"];
        lines[side] = battle.stake > 0 && status.winner === "draw" ? "STAKE RETURNED" : describe(r) || (r.rewarded ? `+${r.exp} EXP` : "");
        const gains = [r.exp ? `+${r.exp} EXP` : null, r.fame ? `+${r.fame} fame` : null].filter(Boolean).join(", ");
        notes.push(`**${battle.sides[side].name}**: ${[r.coins ? `${r.coins > 0 ? "+" : "-"}${Math.abs(r.coins).toLocaleString()} 💠` : null, gains || null, r.ratedPair ? `rating ${r.rating} (${r.ratingChange >= 0 ? "+" : ""}${r.ratingChange})` : null].filter(Boolean).join(" · ") || "no rewards"}`);
      }
      if (settled.tax) notes.push(`-# ${settled.tax.toLocaleString()} 💠 of the pot went to the theater (3% tax).`);
      if (!settled.p1.ratedPair) notes.push("-# You've danced the same partner a lot today, so rating didn't change.");
      if (!settled.p1.rewarded && !settled.p2.rewarded) notes.push("-# Daily reward limit reached.");
    }
    const reasonText = { knockout: "knockout!", decision: "decided on HP", tie: "all tied up", double_knockout: "double knockout", forfeit: "a dancer left the stage", abandoned: "nobody danced", };
    try {
      const png = await render(viewOf(battle, { last: battle.last, end: { winner: status.winner, reason: status.reason, lineA: lines.a, lineB: lines.b } }));
      await broadcast(battle, ui.battlePayload(battle, png, {
        final: true,
        lines: [`**Final** · ${reasonText[status.reason] ?? status.reason}`, ...notes],
      }));
    } catch (err) {
      // Drawing the result card failed, but the battle is settled: still tell everyone the outcome.
      log.warn?.(`⚠️ Dance battle ${battle.id}: couldn't draw the final card: ${err?.message || err}`);
      const who = status.winner === "draw" ? "It's a draw!" : `**${battle.sides[status.winner].name}** wins!`;
      await broadcast(battle, ui.messagePayload([`⚔️ ${who} (${reasonText[status.reason] ?? status.reason})`, ...notes].join("\n")));
    } finally {
      cleanup(battle);
    }
  }

  function cleanup(battle) {
    battle.phase = "done";
    timers.clear(battle.timer);
    for (const side of ["a", "b"]) inBattle.delete(battle.sides[side].userId);
    battles.delete(battle.id);
  }

  /** Something went wrong mid-battle: give the stakes back and tell the players. */
  async function abort(battle, err) {
    log.error?.(`❌ Dance battle ${battle.id} aborted: ${err?.message || err}`);
    if (!battles.has(battle.id)) return;
    battle.phase = "done";
    timers.clear(battle.timer);
    if (!battle.settled) {
      await safe(() => store.refundBattle(battle.id), "refunding");
      await broadcast(battle, ui.messagePayload("🌸 Something went wrong with the stage lights, so this battle was cancelled and any stake was returned."));
    }
    cleanup(battle);
  }

  // ── starting a battle ─────────────────────────────────────────────────────

  async function startBattle(first, second) {
    const id = randomUUID();
    const escrow = await store.openEscrow({ id, p1: first.userId, p2: second.userId, stake: first.stake });
    if (!escrow.ok) return { ok: false, short: escrow.short === "p1" ? first : second };

    const bought = {};
    for (const p of [first, second]) bought[p.userId] = await safe(() => consumeBuffs(p.userId, p.profile.buffs ?? {}), "using battle potions") ?? {};
    const mk = (p) => buildFighter({ id: p.userId, name: p.name, level: p.profile.level, gear: p.profile.gear, buffs: bought[p.userId] });

    // Two dancers in the same channel share one message instead of posting two.
    const shared = first.channelId && first.channelId === second.channelId;
    const battle = {
      id, stake: first.stake, phase: "starting", round: 0, moves: { a: null, b: null }, last: null, deadline: 0, timer: null,
      sides: { a: first, b: second },
      fighters: { a: mk(first), b: mk(second) },
      targets: shared ? ["a"] : ["a", "b"],
    };
    if (shared) await safe(() => second.endpoint.remove(), "removing a duplicate message");
    battles.set(id, battle);
    inBattle.set(first.userId, battle);
    inBattle.set(second.userId, battle);
    await promptRound(battle).catch((err) => abort(battle, err));
    return { ok: true, battle };
  }

  // ── public API ────────────────────────────────────────────────────────────

  /**
   * Put a dancer in the queue, or match them with someone already waiting.
   * entry: { userId, name, guildId, channelId, stake, endpoint, profile }
   * Resolves { status: "busy" } | { status: "queued", expiresAtMs } | { status: "matched", battleId }
   */
  async function join(entry) {
    if (busy(entry.userId)) return { status: "busy" };
    return withLock(entry.stake, async () => {
      if (busy(entry.userId)) return { status: "busy" };
      const list = queues.get(entry.stake) ?? [];
      queues.set(entry.stake, list);

      for (const other of [...list]) {
        if (other.userId === entry.userId) continue;
        // Don't pair the same two players over and over for stakes (alt-account money funnels).
        if (entry.stake > 0 && (await store.pairBattlesToday(entry.userId, other.userId, { now: now() })) >= PAIR_LIMIT) continue;

        list.splice(list.indexOf(other), 1);
        waiting.delete(other.userId);
        timers.clear(other.timer);
        const started = await startBattle(other, entry);
        if (started.ok) return { status: "matched", battleId: started.battle.id };

        // Someone couldn't cover the stake: tell them, and keep looking for the other player.
        const poor = started.short;
        await safe(() => poor.endpoint.update(ui.messagePayload("🌸 You no longer have enough coins for that stake, so the match was cancelled.")), "telling a player they're short");
        if (poor === entry) {
          // The joiner couldn't pay: the player who was waiting goes straight back in the queue.
          other.timer = timers.set(() => { void expire(other); }, queueTimeoutMs);
          list.unshift(other);
          waiting.set(other.userId, other);
          return { status: "short" };
        }
        // `other` was the one who ran short and has been told; `entry` carries on to the next candidate / the queue
      }

      entry.timer = timers.set(() => { void expire(entry); }, queueTimeoutMs);
      list.push(entry);
      waiting.set(entry.userId, entry);
      return { status: "queued", expiresAtMs: now() + queueTimeoutMs };
    });
  }

  async function expire(entry) {
    if (!waiting.has(entry.userId)) return;
    removeFromQueue(entry);
    await safe(() => entry.endpoint.update(ui.messagePayload("🌸 No dance partner showed up this time. Try again in a bit!")), "closing a search");
  }

  function removeFromQueue(entry) {
    timers.clear(entry.timer);
    waiting.delete(entry.userId);
    const list = queues.get(entry.stake) ?? [];
    const i = list.indexOf(entry);
    if (i >= 0) list.splice(i, 1);
  }

  /** Leave the queue. Resolves true if they were waiting. */
  async function cancel(userId) {
    const entry = waiting.get(userId);
    if (!entry) return false;
    removeFromQueue(entry);
    await safe(() => entry.endpoint.update(ui.messagePayload("🌸 Search cancelled.")), "cancelling a search");
    return true;
  }

  /**
   * A dancer pressed a move button. Resolves { ok, reason?, resolved? }.
   * Only the two dancers in a battle can answer, once per round.
   */
  async function handleMove(battleId, userId, move) {
    const battle = battles.get(battleId);
    if (!battle) return { ok: false, reason: "over" };
    const side = battle.sides.a.userId === userId ? "a" : battle.sides.b.userId === userId ? "b" : null;
    if (!side) return { ok: false, reason: "not_yours" };
    if (!MOVES.includes(move)) return { ok: false, reason: "bad_move" };
    if (battle.phase !== "picking") return { ok: false, reason: "not_open" };
    if (battle.moves[side]) return { ok: false, reason: "already" };

    battle.moves[side] = move;
    if (battle.moves.a && battle.moves.b) {
      await resolve(battle);
      return { ok: true, resolved: true };
    }
    await broadcast(battle, { content: ui.statusContent(battle, `**Round ${battle.round}/${ROUNDS}** · ${statusLine(battle)}`) });
    return { ok: true, resolved: false };
  }

  /** Bot is shutting down: refund every battle in progress so nobody's stake is stranded. */
  async function shutdown() {
    for (const [, entry] of waiting) { timers.clear(entry.timer); }
    for (const battle of [...battles.values()]) await abort(battle, new Error("the bot is restarting"));
  }

  return {
    join, cancel, handleMove, shutdown, isBusy: busy,
    isQueued: (userId) => waiting.has(userId),
    battleOf: (userId) => inBattle.get(userId) ?? null,
    stats: () => ({ waiting: waiting.size, battles: battles.size }),
  };
}
