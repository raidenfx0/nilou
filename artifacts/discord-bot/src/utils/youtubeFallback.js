/**
 * Fallback for pasted YouTube links when Lavalink cannot load the video itself.
 *
 * Why: on a datacenter IP (Render Free) YouTube answers the clients that read a
 * video's details with HTTP 403, so `https://youtube.com/watch?v=...` fails. A text
 * search goes through a different client and can still work, so we look up the
 * video's title and search for that instead.
 *
 * Note: this plays the best search match for the title, which is usually the same
 * video but can be another upload of the same song.
 */

const VIDEO_URL =
  /^https?:\/\/(?:(?:www|m|music)\.)?(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{11})(?![\w-])/i;

/** The 11-character video id of a YouTube video link, or null if `query` is not one. */
export function youtubeVideoId(query) {
  return VIDEO_URL.exec(String(query ?? "").trim())?.[1] ?? null;
}

/**
 * Builds a text search query for a YouTube link: "<title> <channel>" from YouTube's
 * public oEmbed endpoint (no API key, not part of the player API that returns 403),
 * or the bare video id if oEmbed is unreachable. Returns null if `query` is not a
 * YouTube video link.
 *
 * @param {string} query
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number, log?: Pick<Console, "warn"> }} [opts]
 * @returns {Promise<string | null>}
 */
export async function youtubeFallbackQuery(query, { fetchImpl = globalThis.fetch, timeoutMs = 6000, log = console } = {}) {
  const id = youtubeVideoId(query);
  if (!id) return null;
  try {
    const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`oEmbed answered HTTP ${res.status}`);
    const { title, author_name: author } = await res.json();
    if (!title) throw new Error("oEmbed returned no title");
    // Auto-generated "Artist - Topic" channels add noise to a search.
    const channel = author && !/ - topic$/i.test(author) ? author : "";
    return `${title} ${channel}`.trim();
  } catch (error) {
    log.warn(`[Music] could not read the title of YouTube video ${id} (${error?.message ?? error}); searching for the video id instead`);
    return id;
  }
}
