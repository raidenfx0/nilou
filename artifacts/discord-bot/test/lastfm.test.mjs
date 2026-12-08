// Run with:  node --test artifacts/discord-bot/test/lastfm.test.mjs
// Uses a mock Last.fm HTTP server plus fake players and a fake database, so it
// needs no network, Discord token, Last.fm account or Postgres.
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";

const KEY = "testkey";
const SECRET = "testsecret";

let server;
let lastRequest;      // { method, query, form }
let respond;          // (req) => { status, body } - set per test

process.env.LASTFM_API_KEY = KEY;
process.env.LASTFM_API_SECRET = SECRET;

const lastfm = await import("../src/utils/lastfm.js");
const { createScrobbler, qualifies, thresholdMs } = await import("../src/utils/scrobbler.js");

// Independent re-implementation of Last.fm's signature rule, to check ours against.
function expectedSig(fields) {
  const base = Object.keys(fields)
    .filter((k) => !["format", "callback", "api_sig"].includes(k))
    .sort()
    .map((k) => k + fields[k])
    .join("");
  return crypto.createHash("md5").update(base + SECRET, "utf8").digest("hex");
}

before(async () => {
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const form = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
      lastRequest = { method: req.method, query: Object.fromEntries(url.searchParams), form, headers: req.headers };
      const { status = 200, body } = respond(lastRequest);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.LASTFM_API_URL = `http://127.0.0.1:${server.address().port}/2.0/`;
});
after(() => server.close());
beforeEach(() => { lastRequest = null; respond = () => ({ body: {} }); });

// ─── API client ─────────────────────────────────────────────────────────────

test("makeSig matches the documented rule and ignores format/callback", () => {
  const params = { method: "auth.getSession", api_key: KEY, token: "abc", format: "json", callback: "x" };
  assert.equal(lastfm.makeSig(params), expectedSig({ method: "auth.getSession", api_key: KEY, token: "abc" }));
});

test("makeSig uses plain code-unit ordering, including for indexed batch keys", () => {
  const params = { "artist[2]": "b", "artist[10]": "a", api_key: KEY };
  assert.equal(lastfm.makeSig(params), expectedSig(params));
});

test("scrobble sends a signed, form-encoded POST with indexed batch params", async () => {
  respond = () => ({ body: { scrobbles: { "@attr": { accepted: 2, ignored: 0 }, scrobble: [{}, {}] } } });
  const res = await lastfm.scrobble("SK", [
    { artist: "Artist A", track: "Song A", timestamp: 1000, duration: 200.4, album: "Alb" },
    { artist: "Artist B", track: "Song B", timestamp: 1300, chosenByUser: false },
  ]);

  assert.equal(lastRequest.method, "POST");
  assert.match(lastRequest.headers["content-type"], /application\/x-www-form-urlencoded/);
  const f = lastRequest.form;
  assert.equal(f.method, "track.scrobble");
  assert.equal(f.sk, "SK");
  assert.equal(f.api_key, KEY);
  assert.equal(f.format, "json");
  assert.equal(f["artist[0]"], "Artist A");
  assert.equal(f["timestamp[0]"], "1000");
  assert.equal(f["duration[0]"], "200");
  assert.equal(f["album[0]"], "Alb");
  assert.equal(f["chosenByUser[1]"], "0");
  assert.equal(f["chosenByUser[0]"], undefined);
  assert.equal(f.api_sig, expectedSig(f), "server-side recomputed signature must match");
  assert.equal(res.accepted, 2);
});

test("scrobble rejects batches larger than 50", async () => {
  const many = Array.from({ length: 51 }, (_, i) => ({ artist: "a", track: "t", timestamp: i }));
  await assert.rejects(() => lastfm.scrobble("SK", many), RangeError);
});

test("parseScrobbleResponse handles a single object, arrays and ignored codes", () => {
  const single = lastfm.parseScrobbleResponse({
    scrobbles: { "@attr": { accepted: 0, ignored: 1 }, scrobble: { ignoredMessage: { code: "1", "#text": "Filtered artist" } } },
  });
  assert.deepEqual(single, { accepted: 0, ignored: 1, results: [{ ignoredCode: 1, ignoredMessage: "Filtered artist" }] });
  assert.deepEqual(lastfm.parseScrobbleResponse({}), { accepted: 0, ignored: 0, results: [] });
});

test("error 9 on an HTTP 403 is surfaced as needsReauth, not retryable", async () => {
  respond = () => ({ status: 403, body: { error: 9, message: "Invalid session key - Please re-authenticate" } });
  await assert.rejects(
    () => lastfm.scrobble("SK", [{ artist: "a", track: "t", timestamp: 1 }]),
    (e) => e instanceof lastfm.LastFmError && e.code === 9 && e.needsReauth && !e.retryable,
  );
});

test("a 200 response carrying an error body is still an error (guide: always inspect the body)", async () => {
  respond = () => ({ status: 200, body: { error: 11, message: "Service offline" } });
  await assert.rejects(
    () => lastfm.updateNowPlaying("SK", { track: "t", artist: "a" }),
    (e) => e.code === 11 && e.retryable === true,
  );
});

test("server errors and garbage bodies are retryable; malformed requests are not", async () => {
  respond = () => ({ status: 500, body: "<html>oops</html>" });
  await assert.rejects(() => lastfm.updateNowPlaying("SK", { track: "t", artist: "a" }), (e) => e.retryable === true);
  respond = () => ({ status: 400, body: { error: 6, message: "Missing required parameter artist" } });
  await assert.rejects(() => lastfm.updateNowPlaying("SK", { track: "t", artist: "a" }), (e) => e.code === 6 && e.retryable === false);
});

test("network failure is retryable", async () => {
  const saved = process.env.LASTFM_API_URL;
  process.env.LASTFM_API_URL = "http://127.0.0.1:1/2.0/"; // nothing listens here
  try {
    await assert.rejects(() => lastfm.getUserInfo("x"), (e) => e instanceof lastfm.LastFmError && e.retryable === true);
  } finally { process.env.LASTFM_API_URL = saved; }
});

test("token flow: getToken and getSession are signed GETs; getAuthUrl carries the token", async () => {
  respond = (req) => {
    assert.equal(req.method, "GET");
    assert.equal(req.query.api_sig, expectedSig(req.query), "signature on " + req.query.method);
    if (req.query.method === "auth.getToken") return { body: { token: "TOK" } };
    if (req.query.method === "auth.getSession") {
      assert.equal(req.query.token, "TOK");
      return { body: { session: { name: "raiden", key: "SESSIONKEY", subscriber: 0 } } };
    }
    throw new Error("unexpected method " + req.query.method);
  };
  const token = await lastfm.getToken();
  assert.equal(token, "TOK");
  const url = new URL(lastfm.getAuthUrl(token));
  assert.equal(url.origin + url.pathname, "https://www.last.fm/api/auth/");
  assert.equal(url.searchParams.get("token"), "TOK");
  assert.equal(url.searchParams.get("api_key"), KEY);
  const session = await lastfm.getSession(token);
  assert.deepEqual({ name: session.name, key: session.key }, { name: "raiden", key: "SESSIONKEY" });
});

test("getSession surfaces 'token not authorized yet' (14) so the UI can ask the user to retry", async () => {
  respond = () => ({ status: 403, body: { error: 14, message: "Unauthorized Token" } });
  await assert.rejects(() => lastfm.getSession("TOK"), (e) => e.code === lastfm.ERR.UNAUTHORIZED_TOKEN);
});

test("getSimilarTracks flattens Last.fm's response", async () => {
  respond = () => ({ body: { similartracks: { track: [{ name: "T1", artist: { name: "A1" } }, { name: "", artist: { name: "x" } }] } } });
  assert.deepEqual(await lastfm.getSimilarTracks("a", "t"), [{ title: "T1", artist: "A1" }]);
});

test("cleanMetadata strips upload noise but leaves real titles alone", () => {
  const c = lastfm.cleanMetadata;
  assert.deepEqual(c("Blank Space (Official Music Video)", "Taylor Swift"), { artist: "Taylor Swift", track: "Blank Space" });
  assert.deepEqual(c("Blank Space", "Taylor Swift - Topic"), { artist: "Taylor Swift", track: "Blank Space" });
  assert.deepEqual(c("Taylor Swift - Blank Space [Lyrics]", "Lyrical Lemonade Music"), { artist: "Taylor Swift", track: "Blank Space" });
  assert.deepEqual(c("Taylor Swift - Blank Space", "TaylorSwiftVEVO"), { artist: "Taylor Swift", track: "Blank Space" });
  // real artist channel + "Song - Live ..." must NOT be reinterpreted as "Artist - Song"
  assert.deepEqual(c("Creep - Live at Glastonbury", "Radiohead"), { artist: "Radiohead", track: "Creep - Live at Glastonbury" });
  // meaningful tags survive
  assert.deepEqual(c("Song (feat. Someone) (Live)", "Band"), { artist: "Band", track: "Song (feat. Someone) (Live)" });
});

// ─── Scrobble tracker ───────────────────────────────────────────────────────

const tick = () => new Promise((r) => setTimeout(r, 15));

function harness({ conn = { lastfm_session_key: "SK", scrobble_enabled: true }, scrobbleImpl, listening = true } = {}) {
  let clock = 1_000_000; // ms; start timestamp therefore = 1000s
  const calls = { scrobble: [], nowPlaying: [], enqueued: [], deleted: [], cleared: [], reauth: [], summary: [] };
  const queue = []; let nextId = 1;

  const fakeLastfm = {
    isConfigured: () => true,
    cleanMetadata: lastfm.cleanMetadata,
    updateNowPlaying: async (sk, meta) => { calls.nowPlaying.push({ sk, meta }); return true; },
    scrobble: async (sk, entries) => {
      if (scrobbleImpl) await scrobbleImpl(sk, entries);
      calls.scrobble.push({ sk, entries });
      return { accepted: entries.length, ignored: 0, results: [] };
    },
  };
  const db = {
    getMusicConnection: async () => conn,
    enqueueScrobble: async (userId, e) => { calls.enqueued.push(e); queue.push({ id: nextId++, user_id: userId, artist: e.artist, track: e.track, album: e.album ?? null, duration: e.duration ?? null, played_at: e.timestamp, chosen_by_user: e.chosenByUser !== false }); },
    getQueuedScrobbles: async (_u, limit) => [...queue].sort((a, b) => a.played_at - b.played_at).slice(0, limit),
    deleteQueuedScrobbles: async (ids) => { calls.deleted.push(...ids); for (const id of ids) { const i = queue.findIndex((r) => r.id === id); if (i >= 0) queue.splice(i, 1); } },
    clearLastFmConnection: async (u) => { calls.cleared.push(u); },
    getScrobbleSummaryChannel: async () => null,
    pruneStaleQueuedScrobbles: async () => {},
    getUsersWithQueuedScrobbles: async () => (queue.length ? [{ user_id: "u1", lastfm_session_key: "SK" }] : []),
  };
  const scrobbler = createScrobbler({
    lastfm: fakeLastfm, db, now: () => clock,
    log: { warn() {}, error() {} },
    isListening: () => listening,
    notifyReauth: async (u) => { calls.reauth.push(u); },
    postSummary: async (g, name, meta) => { calls.summary.push({ g, name, meta }); },
  });

  const player = { data: new Map(), position: 0, guildId: "g1", voiceId: "v1" };
  const track = (over = {}) => ({ title: "Blank Space (Official Video)", author: "Taylor Swift - Topic", length: 200_000, requester: { id: "u1", username: "Raiden" }, ...over });

  /** advance playback: wall-clock ms and track position ms move together unless overridden */
  const advance = (wallMs, posMs = wallMs) => { clock += wallMs; player.position += posMs; scrobbler.onPlayerUpdate(player); };
  return { scrobbler, player, track, calls, queue, advance, db, setClock: (v) => { clock = v; } };
}

test("thresholds follow the Last.fm rule (>30s, half the track or 4 minutes)", () => {
  assert.equal(thresholdMs(200_000), 100_000);
  assert.equal(thresholdMs(600_000), 240_000);
  assert.equal(qualifies(29_000, 29_000), false, "tracks of 30s or less never scrobble");
  assert.equal(qualifies(60_000, 30_000), true);
  assert.equal(qualifies(600_000, 239_000), false);
  assert.equal(qualifies(600_000, 240_000), true);
});

test("scrobbles once, as soon as the threshold is reached, stamped with the START time and cleaned metadata", async () => {
  const h = harness();
  await h.scrobbler.onTrackStart(h.player, h.track());
  assert.equal(h.calls.nowPlaying.length, 1);
  assert.deepEqual(h.calls.nowPlaying[0].meta, { track: "Blank Space", artist: "Taylor Swift", duration: 200 });

  for (let i = 0; i < 19; i++) h.advance(5_000);
  await tick();
  assert.equal(h.calls.scrobble.length, 0, "95s listened < 100s needed");

  h.advance(5_000); // 100s
  await tick();
  assert.equal(h.calls.scrobble.length, 1);
  const e = h.calls.scrobble[0].entries[0];
  assert.deepEqual(e, { artist: "Taylor Swift", track: "Blank Space", duration: 200, timestamp: 1000, chosenByUser: undefined });
  assert.equal(h.calls.summary.length, 1);

  for (let i = 0; i < 5; i++) h.advance(5_000);
  h.scrobbler.onTrackEnd(h.player);
  await tick();
  assert.equal(h.calls.scrobble.length, 1, "never submitted twice");
});

test("Lavalink resuming/moving the same play (a second playerStart for the same track) does not double-scrobble or reset the clock", async () => {
  const h = harness();
  const t = h.track();
  await h.scrobbler.onTrackStart(h.player, t);
  for (let i = 0; i < 10; i++) h.advance(5_000);            // 50s listened

  // Node restarted / session resumed: the library re-sends the SAME track -> playerStart fires again.
  h.setClock(1_000_000 + 50_000 + 20_000);                  // 20s of downtime
  h.player.position = 50_000;
  await h.scrobbler.onTrackStart(h.player, t);
  assert.equal(h.calls.nowPlaying.length, 1, "now-playing is not re-sent for the same play");

  for (let i = 0; i < 12; i++) h.advance(5_000);            // keeps counting: well past the 100s needed
  await tick();
  for (let i = 0; i < 10; i++) h.advance(5_000);
  h.scrobbler.onTrackEnd(h.player);
  await tick();
  assert.equal(h.calls.scrobble.length, 1, "exactly one scrobble for one listen");
  assert.equal(h.calls.scrobble[0].entries[0].timestamp, 1000, "keeps the ORIGINAL start time");
});

test("a genuinely new play of the same track (after it ended, e.g. loop) is a new scrobble", async () => {
  const h = harness();
  const t = h.track();
  await h.scrobbler.onTrackStart(h.player, t);
  for (let i = 0; i < 20; i++) h.advance(5_000);
  h.scrobbler.onTrackEnd(h.player);
  await tick();

  h.player.position = 0;
  await h.scrobbler.onTrackStart(h.player, t);              // same object, but the first play ended
  for (let i = 0; i < 20; i++) h.advance(5_000);
  await tick();
  assert.equal(h.calls.scrobble.length, 2);
  assert.notEqual(h.calls.scrobble[0].entries[0].timestamp, h.calls.scrobble[1].entries[0].timestamp);
});

test("paused time does not count", async () => {
  const h = harness();
  await h.scrobbler.onTrackStart(h.player, h.track());
  for (let i = 0; i < 10; i++) h.advance(5_000);        // 50s listened
  for (let i = 0; i < 60; i++) h.advance(5_000, 0);     // 5 minutes paused: position frozen
  await tick();
  assert.equal(h.calls.scrobble.length, 0);
  for (let i = 0; i < 10; i++) h.advance(5_000);        // 100s total
  await tick();
  assert.equal(h.calls.scrobble.length, 1);
});

test("seeking forward cannot be used to fake listening", async () => {
  const h = harness();
  await h.scrobbler.onTrackStart(h.player, h.track());
  h.advance(5_000);
  h.advance(5_000, 150_000); // jumped 150s ahead in 5s of real time
  await tick();
  assert.equal(h.calls.scrobble.length, 0);
});

test("skipping before the threshold scrobbles nothing", async () => {
  const h = harness();
  await h.scrobbler.onTrackStart(h.player, h.track());
  for (let i = 0; i < 6; i++) h.advance(5_000); // 30s
  h.scrobbler.onTrackEnd(h.player);
  await tick();
  assert.equal(h.calls.scrobble.length, 0);
  assert.equal(h.player.data.has("_scrobble"), false, "state cleaned up");
});

test("natural end that lands between updates still scrobbles (safety net)", async () => {
  const h = harness();
  await h.scrobbler.onTrackStart(h.player, h.track());
  for (let i = 0; i < 19; i++) h.advance(5_000); // 95s, just under; last update missed
  h.scrobbler.onTrackEnd(h.player);
  await tick();
  assert.equal(h.calls.scrobble.length, 1);
});

test("short tracks (<=30s) and users without a link or who opted out are ignored", async () => {
  let h = harness();
  await h.scrobbler.onTrackStart(h.player, h.track({ length: 25_000 }));
  for (let i = 0; i < 6; i++) h.advance(5_000);
  await tick();
  assert.equal(h.calls.scrobble.length, 0);

  h = harness({ conn: { lastfm_session_key: "SK", scrobble_enabled: false } });
  await h.scrobbler.onTrackStart(h.player, h.track());
  for (let i = 0; i < 25; i++) h.advance(5_000);
  await tick();
  assert.equal(h.calls.nowPlaying.length + h.calls.scrobble.length, 0);

  h = harness({ conn: null });
  await h.scrobbler.onTrackStart(h.player, h.track());
  for (let i = 0; i < 25; i++) h.advance(5_000);
  await tick();
  assert.equal(h.calls.nowPlaying.length + h.calls.scrobble.length, 0);
});

test("no scrobble when the requester has left the voice channel", async () => {
  const h = harness({ listening: false });
  await h.scrobbler.onTrackStart(h.player, h.track());
  for (let i = 0; i < 25; i++) h.advance(5_000);
  await tick();
  assert.equal(h.calls.scrobble.length, 0);
});

test("autoplay tracks are flagged chosenByUser=false", async () => {
  const h = harness();
  await h.scrobbler.onTrackStart(h.player, h.track({ autoplay: true }));
  for (let i = 0; i < 20; i++) h.advance(5_000);
  await tick();
  assert.equal(h.calls.scrobble[0].entries[0].chosenByUser, false);
});

test("temporary failure is cached and later delivered in order, oldest first", async () => {
  let failNext = true;
  const h = harness({
    scrobbleImpl: async () => {
      if (failNext) throw new lastfm.LastFmError("Last.fm error 16: temporarily unavailable", { code: 16, retryable: true });
    },
  });
  await h.scrobbler.onTrackStart(h.player, h.track());
  for (let i = 0; i < 20; i++) h.advance(5_000);
  await tick();
  assert.equal(h.calls.enqueued.length, 1, "cached, not lost");
  assert.equal(h.calls.enqueued[0].timestamp, 1000);

  // Next track: older cached scrobble must be flushed (and fail again) -> new one queues behind it.
  h.player.position = 0;
  h.setClock(2_000_000);
  await h.scrobbler.onTrackStart(h.player, h.track({ title: "Second Song" }));
  for (let i = 0; i < 20; i++) h.advance(5_000);
  await tick();
  assert.equal(h.queue.length, 2);
  assert.deepEqual(h.queue.map((r) => r.played_at), [1000, 2000], "order preserved");

  // Service recovers: retry delivers both in a single ordered batch and empties the cache.
  failNext = false;
  assert.equal(await h.scrobbler.flushQueue("u1", "SK"), true);
  const batch = h.calls.scrobble.at(-1).entries;
  assert.deepEqual(batch.map((e) => e.timestamp), [1000, 2000]);
  assert.equal(h.queue.length, 0);
});

test("invalid session key (9) unlinks the account and notifies the user instead of caching", async () => {
  const h = harness({
    scrobbleImpl: async () => { throw new lastfm.LastFmError("Last.fm error 9: Invalid session key", { code: 9 }); },
  });
  await h.scrobbler.onTrackStart(h.player, h.track());
  for (let i = 0; i < 20; i++) h.advance(5_000);
  await tick();
  assert.deepEqual(h.calls.cleared, ["u1"]);
  assert.deepEqual(h.calls.reauth, ["u1"]);
  assert.equal(h.calls.enqueued.length, 0);
});

test("a malformed (non-retryable) scrobble is dropped, not cached forever", async () => {
  const h = harness({
    scrobbleImpl: async () => { throw new lastfm.LastFmError("Last.fm error 6: Invalid parameters", { code: 6, retryable: false }); },
  });
  await h.scrobbler.onTrackStart(h.player, h.track());
  for (let i = 0; i < 20; i++) h.advance(5_000);
  await tick();
  assert.equal(h.calls.enqueued.length, 0);
  assert.equal(h.calls.cleared.length, 0);
});

test("a poisoned cached batch is dropped so it cannot block newer scrobbles", async () => {
  const h = harness({
    scrobbleImpl: async (_sk, entries) => {
      if (entries.some((e) => e.track === "BAD")) throw new lastfm.LastFmError("Last.fm error 6", { code: 6, retryable: false });
    },
  });
  await h.db.enqueueScrobble("u1", { artist: "x", track: "BAD", timestamp: 500 });
  assert.equal(await h.scrobbler.flushQueue("u1", "SK"), true);
  assert.equal(h.queue.length, 0);
});
