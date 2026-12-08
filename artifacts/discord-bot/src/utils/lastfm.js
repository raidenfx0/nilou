/**
 * Last.fm API client for Nilou Bot.
 *
 * Covers the desktop-style auth flow (auth.getToken -> user authorises ->
 * auth.getSession), now-playing, batched scrobbling, similar tracks (used by
 * autoplay) and basic profile reads.
 *
 * Error handling follows Last.fm's scrobbling guide: the HTTP status alone is
 * never trusted, the JSON body is always inspected, and every failure is thrown
 * as a LastFmError that says whether a retry makes sense.
 */
import crypto from "node:crypto";

const DEFAULT_API_URL = "https://ws.audioscrobbler.com/2.0/";
const AUTH_URL = "https://www.last.fm/api/auth/";
const REQUEST_TIMEOUT_MS = 10_000;
const USER_AGENT = "NilouBot/1.0 (+https://github.com/raidenfx0/nilou)";
export const MAX_BATCH = 50;

// Read lazily so the module works regardless of when env vars are loaded.
const apiKey = () => process.env.LASTFM_API_KEY || "";
const apiSecret = () => process.env.LASTFM_API_SECRET || "";
const apiUrl = () => process.env.LASTFM_API_URL || DEFAULT_API_URL;

export const ERR = Object.freeze({
  AUTH_FAILED: 4,
  INVALID_PARAMS: 6,
  INVALID_SESSION_KEY: 9,
  INVALID_API_KEY: 10,
  SERVICE_OFFLINE: 11,
  INVALID_SIGNATURE: 13,
  UNAUTHORIZED_TOKEN: 14,
  TOKEN_EXPIRED: 15,
  TEMP_UNAVAILABLE: 16,
  SUSPENDED_API_KEY: 26,
  RATE_LIMIT: 29,
});

// Codes the guide says are worth retrying later.
const RETRYABLE_CODES = new Set([ERR.SERVICE_OFFLINE, ERR.TEMP_UNAVAILABLE, ERR.RATE_LIMIT]);

export class LastFmError extends Error {
  constructor(message, { code = null, status = null, retryable = false } = {}) {
    super(message);
    this.name = "LastFmError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
  /** The stored session key is no longer valid; the user must re-link. */
  get needsReauth() {
    return this.code === ERR.INVALID_SESSION_KEY;
  }
}

export function isConfigured() {
  return Boolean(apiKey() && apiSecret());
}

/** Read-only calls (e.g. similar tracks for autoplay) only need the API key. */
export function hasApiKey() {
  return Boolean(apiKey());
}

/**
 * Build the api_sig: md5 of every param (except format/callback/api_sig) sorted
 * by name, concatenated as name+value, with the shared secret appended.
 * Sorting is plain code-unit order (Last.fm's documented ASCII ordering) rather
 * than localeCompare, so the signature can never depend on the host's locale.
 */
export function makeSig(params, secret = apiSecret()) {
  const base = Object.keys(params)
    .filter((k) => k !== "format" && k !== "callback" && k !== "api_sig" && params[k] != null)
    .sort()
    .map((k) => `${k}${params[k]}`)
    .join("");
  return crypto.createHash("md5").update(base + secret, "utf8").digest("hex");
}

async function callApi(params, { write = false, sign = false } = {}) {
  const all = { ...params, api_key: apiKey() };
  for (const k of Object.keys(all)) {
    if (all[k] == null || all[k] === "") delete all[k];
  }
  if (write || sign) all.api_sig = makeSig(all);
  all.format = "json";

  const body = new URLSearchParams(Object.entries(all).map(([k, v]) => [k, String(v)]));

  let res;
  try {
    res = await fetch(write ? apiUrl() : `${apiUrl()}?${body}`, {
      method: write ? "POST" : "GET",
      headers: {
        "user-agent": USER_AGENT,
        accept: "application/json",
        ...(write && { "content-type": "application/x-www-form-urlencoded; charset=UTF-8" }),
      },
      body: write ? body : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    // Network failure / timeout: always worth retrying.
    throw new LastFmError(`Last.fm request failed: ${err?.message || err}`, { retryable: true });
  }

  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* handled below */ }

  // A 200 does not mean success and a 4xx still carries a useful body.
  if (data && data.error) {
    const code = Number(data.error);
    throw new LastFmError(`Last.fm error ${code}: ${data.message || "unknown"}`, {
      code,
      status: res.status,
      retryable: RETRYABLE_CODES.has(code),
    });
  }
  if (!res.ok) {
    throw new LastFmError(`Last.fm HTTP ${res.status}: ${text.slice(0, 200)}`, {
      status: res.status,
      retryable: res.status >= 500 || res.status === 429,
    });
  }
  if (!data) {
    throw new LastFmError("Last.fm returned a non-JSON response", { status: res.status, retryable: true });
  }
  return data;
}

// ─── Auth ───────────────────────────────────────────────────────────────────

/** Step 1: fetch a request token (valid for 60 minutes, single use). */
export async function getToken() {
  const data = await callApi({ method: "auth.getToken" }, { sign: true });
  if (!data.token) throw new LastFmError("Last.fm did not return a token");
  return data.token;
}

/** Step 2: the page the user opens to approve the token. */
export function getAuthUrl(token) {
  const url = new URL(AUTH_URL);
  url.searchParams.set("api_key", apiKey());
  if (token) url.searchParams.set("token", token);
  return url.toString();
}

/** Step 3: exchange an authorised token for a permanent session key. */
export async function getSession(token) {
  const data = await callApi({ method: "auth.getSession", token }, { sign: true });
  if (!data.session?.key) throw new LastFmError("Last.fm did not return a session");
  return data.session; // { name, key, subscriber }
}

// ─── Now playing & scrobbling ───────────────────────────────────────────────

/**
 * Tell Last.fm what the user just started playing.
 * meta: { track, artist, album?, duration? (seconds) }
 * Per the guide, failed now-playing requests should not be retried.
 */
export async function updateNowPlaying(sessionKey, meta) {
  await callApi(
    {
      method: "track.updateNowPlaying",
      sk: sessionKey,
      track: meta.track,
      artist: meta.artist,
      album: meta.album,
      duration: meta.duration > 0 ? Math.round(meta.duration) : undefined,
    },
    { write: true },
  );
  return true;
}

/**
 * Submit 1-50 scrobbles in one request.
 * entries: [{ track, artist, album?, duration? (s), timestamp (unix s, play START), chosenByUser? }]
 * Resolves with { accepted, ignored, results } where results lists any
 * per-scrobble ignored codes (filtered artist, timestamp too old, ...).
 */
export async function scrobble(sessionKey, entries) {
  const list = Array.isArray(entries) ? entries : [entries];
  if (!list.length) return { accepted: 0, ignored: 0, results: [] };
  if (list.length > MAX_BATCH) throw new RangeError(`A scrobble batch holds at most ${MAX_BATCH} entries`);

  const params = { method: "track.scrobble", sk: sessionKey };
  list.forEach((e, i) => {
    params[`artist[${i}]`] = e.artist;
    params[`track[${i}]`] = e.track;
    params[`timestamp[${i}]`] = e.timestamp;
    if (e.album) params[`album[${i}]`] = e.album;
    if (e.duration > 0) params[`duration[${i}]`] = Math.round(e.duration);
    // Only send this when the user did not choose the track (e.g. autoplay).
    if (e.chosenByUser === false) params[`chosenByUser[${i}]`] = 0;
  });

  const data = await callApi(params, { write: true });
  return parseScrobbleResponse(data);
}

export function parseScrobbleResponse(data) {
  const attr = data?.scrobbles?.["@attr"] || {};
  const items = [].concat(data?.scrobbles?.scrobble ?? []);
  return {
    accepted: Number(attr.accepted ?? 0),
    ignored: Number(attr.ignored ?? 0),
    results: items.map((s) => ({
      ignoredCode: Number(s?.ignoredMessage?.code ?? 0),
      ignoredMessage: s?.ignoredMessage?.["#text"] || "",
    })),
  };
}

// ─── Reads ──────────────────────────────────────────────────────────────────

export async function getUserInfo(username) {
  const data = await callApi({ method: "user.getInfo", user: username });
  return data?.user || null;
}

/** Tracks Last.fm considers similar. Needs only the API key (used by autoplay). */
export async function getSimilarTracks(artist, track, limit = 10) {
  const data = await callApi({ method: "track.getSimilar", artist, track, limit, autocorrect: 1 });
  return [].concat(data?.similartracks?.track ?? [])
    .map((t) => ({ title: t?.name, artist: t?.artist?.name }))
    .filter((t) => t.title && t.artist);
}

// ─── Metadata cleanup ───────────────────────────────────────────────────────

// Tags uploaders add to YouTube titles that would otherwise create junk tracks.
const NOISE_BRACKETS =
  /\s*[(\[{][^)\]}]*\b(?:official|lyrics?|lyric video|audio|video|music video|visuali[sz]er|hd|hq|4k|mv|m\/v|remaster(?:ed)?|explicit)\b[^)\]}]*[)\]}]/gi;
const NOISE_PIPE_SUFFIX = /\s*[|｜]\s*(?:official|lyrics?|audio|video|music video|hd|hq|4k)\b.*$/i;
const UPLOADER_LIKE = /(records|recordings|music|vevo|official|entertainment|label|channel|\btv\b|lyrics?)$/i;

const normalise = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Best-effort cleanup of streaming-source metadata. Deliberately conservative:
 * it only restructures "Artist - Title" when the artist side matches the
 * uploader (or the uploader looks like a label/channel), so a real artist
 * channel with a title like "Song - Live at X" is left alone.
 */
export function cleanMetadata(title, author) {
  let t = String(title ?? "").trim();
  let a = String(author ?? "").trim();

  const topicChannel = /\s*-\s*Topic$/i.test(a);
  a = a.replace(/\s*-\s*Topic$/i, "").replace(/\s*VEVO$/i, "").trim();

  t = t.replace(NOISE_BRACKETS, "").replace(NOISE_PIPE_SUFFIX, "").replace(/\s{2,}/g, " ").trim();

  if (!topicChannel) {
    const parts = t.split(/\s+[-–—]\s+/);
    if (parts.length >= 2) {
      const left = parts[0].trim();
      const right = parts.slice(1).join(" - ").trim();
      const nl = normalise(left);
      const na = normalise(a);
      const authorMatchesLeft = na && nl && (nl.includes(na) || na.includes(nl));
      if (left && right && (authorMatchesLeft || !a || UPLOADER_LIKE.test(a))) {
        return { artist: left, track: right };
      }
    }
  }
  return { artist: a, track: t };
}
