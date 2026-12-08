/**
 * Last.fm scrobble tracking for Nilou's music player.
 *
 * How it works
 *  - On track start: remember the start time (Last.fm wants the START of the
 *    play as the timestamp), look up the requester's Last.fm link and send
 *    "now playing".
 *  - On every Lavalink player update (~5s): add the playback progress made since
 *    the last tick. Pauses add nothing and seeks are clamped to wall-clock time,
 *    so only genuinely listened time counts.
 *  - As soon as the track qualifies (longer than 30s and listened for half its
 *    length or 4 minutes, whichever is first) it is submitted immediately, so a
 *    skip, /music stop or crash after that point cannot lose it.
 *  - Failures are handled per Last.fm's guide: temporary errors are cached in the
 *    database and retried in order (also after restarts), an invalid session
 *    key unlinks the account and tells the user, anything else is logged and dropped.
 */
import { LastFmError, MAX_BATCH } from "./lastfm.js";
import * as realLastfm from "./lastfm.js";

export const MIN_TRACK_MS = 30_000;
export const MAX_THRESHOLD_MS = 240_000;
const STATE_KEY = "_scrobble";

/** Listen time required before a track of this length may be scrobbled. */
export const thresholdMs = (lengthMs) => Math.min(Math.floor(lengthMs / 2), MAX_THRESHOLD_MS);

export function qualifies(lengthMs, listenedMs) {
  return Number.isFinite(lengthMs) && lengthMs > MIN_TRACK_MS && listenedMs >= thresholdMs(lengthMs);
}

// Load the database layer on first use so this module stays cheap to import (and testable).
const lazyDb = new Proxy({}, {
  get: (_, fn) => async (...args) => (await import("../db/index.js"))[fn](...args),
});

export function createScrobbler(overrides = {}) {
  let client = overrides.client ?? null;
  const lf = overrides.lastfm ?? realLastfm;
  const db = overrides.db ?? lazyDb;
  const now = overrides.now ?? Date.now;
  const log = overrides.log ?? console;

  const inflightFlushes = new Map();

  // ── side effects (overridable in tests) ──────────────────────────────────

  const notifyReauth = overrides.notifyReauth ?? (async (userId) => {
    try {
      const user = await client?.users.fetch(userId);
      await user?.send(
        "🎵 Your Last.fm session is no longer valid, so I've stopped scrobbling for you. " +
        "Use **/connect** to link Last.fm again.",
      );
    } catch { /* DMs may be closed */ }
  });

  const postSummary = overrides.postSummary ?? (async (guildId, requesterName, meta) => {
    try {
      const channelId = await db.getScrobbleSummaryChannel(guildId);
      const channel = channelId && client?.channels.cache.get(channelId);
      if (!channel) return;
      const { EmbedBuilder } = await import("discord.js");
      const { NILOU_RED } = await import("../theme.js");
      await channel.send({
        embeds: [
          new EmbedBuilder()
            .setColor(NILOU_RED)
            .setDescription(`🎵 **${requesterName}** scrobbled **${meta.track}** by ${meta.artist} to Last.fm`),
        ],
      });
    } catch { /* summary is best effort */ }
  });

  // Only scrobble for someone who is actually in the bot's voice channel.
  const isListening = overrides.isListening ?? ((player, userId) => {
    if (!client) return true;
    const voiceState = client.guilds.cache.get(player.guildId)?.voiceStates.cache.get(userId);
    return voiceState?.channelId === player.voiceId;
  });

  // ── error handling ───────────────────────────────────────────────────────

  async function invalidateSession(userId) {
    log.warn?.(`⚠️ Last.fm session for ${userId} is invalid; unlinking.`);
    await db.clearLastFmConnection(userId).catch((e) => log.error?.("Last.fm unlink failed:", e.message));
    await notifyReauth(userId);
  }

  /** @returns {Promise<void>} */
  async function handleFailure(userId, err, what, entry = null) {
    if (!(err instanceof LastFmError)) {
      log.error?.(`❌ Last.fm ${what} failed unexpectedly:`, err?.message || err);
      return;
    }
    if (err.needsReauth) return invalidateSession(userId);
    if (what === "scrobble" && entry && err.retryable) {
      log.warn?.(`⚠️ Last.fm scrobble deferred (${err.message}); cached for retry.`);
      return db.enqueueScrobble(userId, entry).catch((e) => log.error?.("Scrobble cache write failed:", e.message));
    }
    log.error?.(`❌ Last.fm ${what} failed: ${err.message}`);
  }

  // ── delivery ─────────────────────────────────────────────────────────────

  async function doFlush(userId, sessionKey) {
    for (;;) {
      const rows = await db.getQueuedScrobbles(userId, MAX_BATCH).catch((e) => {
        log.error?.("Scrobble cache read failed:", e.message);
        return null;
      });
      if (rows === null) return false;
      if (!rows.length) return true;

      const entries = rows.map((r) => ({
        artist: r.artist,
        track: r.track,
        album: r.album || undefined,
        duration: r.duration || undefined,
        timestamp: Number(r.played_at),
        chosenByUser: r.chosen_by_user ? undefined : false,
      }));
      const ids = rows.map((r) => r.id);

      try {
        await lf.scrobble(sessionKey, entries);
        await db.deleteQueuedScrobbles(ids);
      } catch (err) {
        if (err instanceof LastFmError && err.needsReauth) {
          await invalidateSession(userId);
        } else if (err instanceof LastFmError && !err.retryable) {
          // A malformed batch will fail forever and block newer scrobbles - drop it.
          log.error?.(`❌ Dropping ${ids.length} cached scrobble(s) for ${userId}: ${err.message}`);
          await db.deleteQueuedScrobbles(ids).catch(() => {});
          continue;
        } else {
          log.warn?.(`⚠️ Cached scrobbles for ${userId} still undeliverable: ${err?.message || err}`);
        }
        return false;
      }
      if (rows.length < MAX_BATCH) return true;
    }
  }

  /** Send everything cached for this user, oldest first. Resolves true when the cache is empty. */
  function flushQueue(userId, sessionKey) {
    if (inflightFlushes.has(userId)) return inflightFlushes.get(userId);
    const p = doFlush(userId, sessionKey).finally(() => inflightFlushes.delete(userId));
    inflightFlushes.set(userId, p);
    return p;
  }

  async function submit(state, guildId) {
    const { userId, meta, track, sessionKey } = state;
    const lengthMs = track.length ?? 0;
    const entry = {
      artist: meta.artist,
      track: meta.track,
      duration: lengthMs > 0 ? lengthMs / 1000 : undefined,
      timestamp: state.startedAt,
      // Autoplay is a recommendation, not the user's choice (see Last.fm's guide).
      chosenByUser: track.autoplay ? false : undefined,
    };

    // Older cached scrobbles must go first; if they can't be delivered, queue behind them.
    const cacheEmpty = await flushQueue(userId, sessionKey);
    if (!cacheEmpty) {
      await db.enqueueScrobble(userId, entry).catch((e) => log.error?.("Scrobble cache write failed:", e.message));
      return;
    }

    try {
      const result = await lf.scrobble(sessionKey, [entry]);
      if (result.ignored > 0) {
        const why = result.results.map((r) => `${r.ignoredCode}${r.ignoredMessage ? ` (${r.ignoredMessage})` : ""}`).join(", ");
        log.warn?.(`⚠️ Last.fm ignored "${meta.artist} - ${meta.track}": ${why}`);
        return;
      }
      if (guildId) postSummary(guildId, track.requester?.username || "Someone", meta);
    } catch (err) {
      await handleFailure(userId, err, "scrobble", entry);
    }
  }

  // ── player hooks ─────────────────────────────────────────────────────────

  async function onTrackStart(player, track) {
    // The same track starting again while its play is still open means Lavalink
    // resumed or moved it (node restart, session resume, player move) - it is not a
    // new listen. Keep the original start time and listen time, don't resend
    // now-playing, and re-baseline the position on the next update.
    const open = player.data.get(STATE_KEY);
    if (open && open.track === track) {
      open.lastPos = null;
      open.lastWall = now();
      return;
    }

    const state = {
      track,
      userId: track?.requester?.id ?? null,
      startedAt: Math.floor(now() / 1000),
      listenedMs: 0,
      lastPos: 0,
      lastWall: now(),
      ready: false,
      submitted: false,
      sessionKey: null,
      meta: null,
    };
    player.data.set(STATE_KEY, state);

    if (!state.userId || !track?.title || !lf.isConfigured()) return;

    try {
      const conn = await db.getMusicConnection(state.userId);
      if (player.data.get(STATE_KEY) !== state) return; // track changed during the lookup
      if (!conn?.lastfm_session_key || conn.scrobble_enabled === false) return;

      const meta = lf.cleanMetadata(track.title, track.author);
      if (!meta.artist || !meta.track) return; // nothing Last.fm would accept

      state.sessionKey = conn.lastfm_session_key;
      state.meta = meta;
      state.ready = true;
    } catch (err) {
      log.error?.("❌ Last.fm connection lookup failed:", err?.message || err);
      return;
    }

    // Now playing is advisory: never retried, never blocks playback.
    lf.updateNowPlaying(state.sessionKey, {
      track: state.meta.track,
      artist: state.meta.artist,
      duration: track.length > 0 ? track.length / 1000 : undefined,
    }).catch((err) => handleFailure(state.userId, err, "now-playing"));
  }

  function onPlayerUpdate(player) {
    const state = player.data.get(STATE_KEY);
    if (!state || state.submitted) return;

    const wall = now();
    const pos = player.position ?? 0;
    if (state.lastPos == null) { // first update after a resume: just take a new baseline
      state.lastPos = pos;
      state.lastWall = wall;
      return;
    }
    const wallDelta = wall - state.lastWall;
    const posDelta = pos - state.lastPos;
    state.lastWall = wall;
    state.lastPos = pos;

    // Real playback progress since the last tick. A pause gives 0; a forward
    // seek is clamped to elapsed wall-clock time so it cannot be used to "listen".
    if (posDelta > 0) state.listenedMs += Math.min(posDelta, wallDelta + 1000);

    if (state.ready && qualifies(state.track.length ?? 0, state.listenedMs) && isListening(player, state.userId)) {
      state.submitted = true;
      submit(state, player.guildId).catch((err) => log.error?.("❌ Scrobble submit crashed:", err?.message || err));
    }
  }

  function onTrackEnd(player) {
    const state = player.data.get(STATE_KEY);
    player.data.delete(STATE_KEY);
    if (!state || state.submitted || !state.ready) return;

    // Safety net: a natural finish can land between two ~5s updates, so allow one missed tick.
    if (qualifies(state.track.length ?? 0, state.listenedMs + 5_000) && isListening(player, state.userId)) {
      state.submitted = true;
      submit(state, player.guildId).catch((err) => log.error?.("❌ Scrobble submit crashed:", err?.message || err));
    }
  }

  /** Periodically retry anything in the cache (also covers bot restarts). */
  function startRetryLoop({ intervalMs = 10 * 60_000, firstRunMs = 15_000 } = {}) {
    const tick = async () => {
      try {
        await db.pruneStaleQueuedScrobbles();
        const users = await db.getUsersWithQueuedScrobbles();
        for (const u of users) await flushQueue(u.user_id, u.lastfm_session_key);
      } catch (err) {
        log.error?.("❌ Scrobble retry loop failed:", err?.message || err);
      }
    };
    const first = setTimeout(tick, firstRunMs);
    const timer = setInterval(tick, intervalMs);
    first.unref?.();
    timer.unref?.();
    return () => { clearTimeout(first); clearInterval(timer); };
  }

  return {
    setClient(c) { client = c; },
    onTrackStart,
    onPlayerUpdate,
    onTrackEnd,
    flushQueue,
    startRetryLoop,
  };
}

/** Shared instance used by the bot. index.js calls scrobbler.setClient(client) once. */
export const scrobbler = createScrobbler();
