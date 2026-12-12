/**
 * Member of the Month: activity collector (messages + voice time).
 *
 *  - Messages are counted per user / channel / UTC day.
 *  - Voice time is measured per user / voice channel / UTC day. A session starts when
 *    someone joins a (non-AFK) voice channel and is settled on every state change and
 *    on every flush, so a restart loses at most ~30 seconds, and time that spans
 *    midnight (or a month boundary) is split onto the right days.
 *  - Everything is buffered in memory and written in ONE batched statement every 30s
 *    (and on shutdown), so busy channels don't cost a query per message.
 *
 * Bots and webhooks are never counted. Blacklisting is NOT applied here: activity is
 * recorded for everyone and the blacklist is applied when ranking, so changing it
 * takes effect retroactively.
 */
import { splitByUtcDay, utcDay } from "./motmScore.js";

export const FLUSH_MS = 30_000;
// Never credit more than this for a single gap (guards against a stalled process).
const MAX_GAP_MS = 5 * 60_000;

// Load the database layer on first use so this module stays cheap to import (and testable).
const lazyDb = new Proxy({}, {
  get: (_, fn) => async (...args) => (await import("../db/motm.js"))[fn](...args),
});

export function createActivityTracker({ db = lazyDb, now = Date.now, log = console } = {}) {
  const buffer = new Map();   // "guild|day|user|channel" -> row with pending increments
  const sessions = new Map(); // "guild|user" -> { guildId, userId, channelId, lastTick }
  let timer = null;
  let lastErrorLog = 0;

  function add({ guildId, day, userId, channelId, messages = 0, voiceMs = 0 }) {
    const key = `${guildId}|${day}|${userId}|${channelId}`;
    const row = buffer.get(key);
    if (row) {
      row.messages += messages;
      row.voiceMs += voiceMs;
    } else {
      buffer.set(key, { guildId, day, userId, channelId, messages, voiceMs });
    }
  }

  // ── messages ─────────────────────────────────────────────────────────────

  function recordMessage(message) {
    if (!message?.guildId || !message.author || message.author.bot || message.webhookId || message.system) return false;
    add({
      guildId: message.guildId,
      day: utcDay(message.createdTimestamp ?? now()),
      userId: message.author.id,
      channelId: message.channelId,
      messages: 1,
    });
    return true;
  }

  // ── voice ────────────────────────────────────────────────────────────────

  function trackable(state) {
    if (!state?.channelId || !state.member || state.member.user?.bot) return false;
    if (state.guild?.afkChannelId && state.channelId === state.guild.afkChannelId) return false;
    return true;
  }

  function accrue(session, t) {
    const elapsed = Math.min(t - session.lastTick, MAX_GAP_MS);
    if (elapsed > 0) {
      for (const part of splitByUtcDay(t - elapsed, t)) {
        add({ guildId: session.guildId, day: part.day, userId: session.userId, channelId: session.channelId, voiceMs: part.ms });
      }
    }
    session.lastTick = t;
  }

  function onVoiceStateUpdate(oldState, newState, t = now()) {
    const guildId = (newState?.guild ?? oldState?.guild)?.id;
    const userId = newState?.id ?? oldState?.id;
    if (!guildId || !userId) return;

    const key = `${guildId}|${userId}`;
    const existing = sessions.get(key);
    if (existing) accrue(existing, t); // settle time in the channel they were in

    if (trackable(newState)) {
      sessions.set(key, { guildId, userId, channelId: newState.channelId, lastTick: t });
    } else {
      sessions.delete(key);
    }
  }

  /** Start sessions for people already in voice when the bot (re)starts. */
  function seedVoiceSessions(client, t = now()) {
    let seeded = 0;
    for (const guild of client.guilds.cache.values()) {
      for (const state of guild.voiceStates.cache.values()) {
        if (!trackable(state)) continue;
        sessions.set(`${guild.id}|${state.id}`, { guildId: guild.id, userId: state.id, channelId: state.channelId, lastTick: t });
        seeded++;
      }
    }
    return seeded;
  }

  // ── persistence ──────────────────────────────────────────────────────────

  async function flush() {
    const t = now();
    for (const session of sessions.values()) accrue(session, t);
    if (!buffer.size) return 0;

    const rows = [...buffer.values()];
    buffer.clear();
    try {
      await db.addActivityBatch(rows);
      return rows.length;
    } catch (err) {
      // Put the increments back so nothing is lost; the next flush retries them.
      for (const r of rows) add(r);
      if (t - lastErrorLog > 5 * 60_000) {
        lastErrorLog = t;
        log.error?.("❌ Member of the Month: activity flush failed (will retry):", err?.message || err);
      }
      return 0;
    }
  }

  function start(client) {
    if (client) seedVoiceSessions(client);
    if (!timer) {
      timer = setInterval(() => { void flush(); }, FLUSH_MS);
      timer.unref?.();
    }
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return {
    recordMessage,
    onVoiceStateUpdate,
    seedVoiceSessions,
    flush,
    start,
    stop,
    stats: () => ({ buffered: buffer.size, sessions: sessions.size }),
  };
}

/** Shared instance used by the bot. */
export const activityTracker = createActivityTracker();
