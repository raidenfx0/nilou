/**
 * Per-guild music session helpers: autoplay and idle disconnect.
 */
import * as lastfm from "./lastfm.js";

const IDLE_LEAVE_MS = 3 * 60_000;
const HISTORY_LIMIT = 50;

const keyOf = (artist, title) => `${artist}|${title}`.toLowerCase().replace(/[^\p{L}\p{N}|]+/gu, "");

function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function findPlayable(manager, query, requester) {
  const result = await manager.search(query, { requester, engine: "youtube_music" }).catch(() => null);
  return result?.tracks ?? [];
}

/**
 * Pick something that fits the last finished track, queue it and start playing.
 * Uses Last.fm "similar tracks" when an API key is configured, otherwise falls
 * back to more songs by the same artist. Never repeats a recent pick.
 * @returns {Promise<KazagumoTrack|null>} the queued track, or null if nothing was found.
 */
export async function queueAutoplayTrack(client, player) {
  const seed = player.queue.previous?.[0];
  if (!seed) return null;

  const seedMeta = lastfm.cleanMetadata(seed.title, seed.author);
  const history = player.data.get("_autoplayHistory") ?? [];
  const seen = new Set(history);
  seen.add(keyOf(seedMeta.artist, seedMeta.track));

  const accept = (track) => {
    const m = lastfm.cleanMetadata(track.title, track.author);
    return !seen.has(keyOf(m.artist, m.track)) ? m : null;
  };

  let pick = null;

  if (lastfm.hasApiKey() && seedMeta.artist && seedMeta.track) {
    try {
      const similar = await lastfm.getSimilarTracks(seedMeta.artist, seedMeta.track, 15);
      for (const cand of shuffled(similar).slice(0, 5)) {
        if (seen.has(keyOf(cand.artist, cand.title))) continue;
        const [first] = await findPlayable(client.manager, `${cand.artist} ${cand.title}`, seed.requester);
        if (first && accept(first)) { pick = first; break; }
      }
    } catch (err) {
      console.warn("⚠️ Autoplay: Last.fm similar-tracks lookup failed:", err.message);
    }
  }

  if (!pick && seedMeta.artist) {
    const tracks = await findPlayable(client.manager, seedMeta.artist, seed.requester);
    pick = tracks.find((t) => accept(t)) ?? null;
  }
  if (!pick) return null;

  const m = lastfm.cleanMetadata(pick.title, pick.author);
  history.push(keyOf(m.artist, m.track));
  player.data.set("_autoplayHistory", history.slice(-HISTORY_LIMIT));

  pick.autoplay = true; // so scrobbles are flagged as not chosen by the listener
  player.queue.add(pick);
  await player.play();
  return pick;
}

export function clearIdleLeave(player) {
  const timer = player?.data?.get("_idleTimer");
  if (timer) clearTimeout(timer);
  player?.data?.delete("_idleTimer");
}

/**
 * Leave the voice channel after a few idle minutes, unless 24/7 mode is on.
 * Cancelled automatically when the next track starts (see clearIdleLeave).
 */
export function scheduleIdleLeave(client, player, delayMs = IDLE_LEAVE_MS) {
  clearIdleLeave(player);
  if (player.data.get("247")) return;

  const timer = setTimeout(async () => {
    player.data.delete("_idleTimer");
    if (player.playing || player.queue.current || player.data.get("247")) return;
    try {
      const channel = player.textId && client.channels.cache.get(player.textId);
      await channel?.send("🌸 ✦ The theater has been quiet for a while, so I'll take my bow. Call me back any time with `/music play`!");
    } catch { /* channel may be gone */ }
    await player.destroy().catch(() => {});
  }, delayMs);
  timer.unref?.();
  player.data.set("_idleTimer", timer);
}
