// Run with:  node --test artifacts/discord-bot/test/music.test.mjs
// Fake Discord interactions/players + a mock Last.fm server; no network, token or database.
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.LASTFM_API_KEY = "testkey";
process.env.LASTFM_API_SECRET = "testsecret";
process.env.DATABASE_URL = "postgres://nobody@127.0.0.1:1/none"; // never connected: pool.query is stubbed below

let server; let respond;
before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const out = respond(Object.fromEntries(url.searchParams));
    res.writeHead(out.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify(out.body));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.LASTFM_API_URL = `http://127.0.0.1:${server.address().port}/2.0/`;
});
after(() => server.close());
beforeEach(() => { respond = () => ({ body: {} }); });

const { pool } = await import("../src/db/index.js");
let sqlLog = [];
pool.query = async (sql, params) => { sqlLog.push({ sql: String(sql), params }); return { rows: [] }; };

const link = await import("../src/utils/lastfmLink.js");
const music = await import("../src/commands/music.js");
const { handleMusicButton } = await import("../src/utils/musicControls.js");
const session = await import("../src/utils/musicSession.js");

// Mirrors KazagumoQueue: an Array subclass whose add() appends one or many tracks.
class FakeQueue extends Array {
  add(t) { for (const x of [].concat(t)) this.push(x); return this; }
}
const mkTrack = (n, extra = {}) => ({ title: `Song ${n}`, author: `Artist ${n}`, length: 180_000, uri: `https://x/${n}`, identifier: `id${n}`, requester: { id: "u1", username: "Raiden" }, ...extra });

function mkPlayer(over = {}) {
  const calls = { skip: 0, seek: [], destroy: 0, play: 0, pause: [], loop: [] };
  const queue = new FakeQueue();
  queue.current = mkTrack(1);
  queue.previous = [];
  const p = {
    guildId: "g1", voiceId: "v1", textId: "c1", queue, data: new Map(), loop: "none", paused: false, playing: true, position: 0, calls,
    skip() { calls.skip++; return p; },
    seek: async (ms) => { calls.seek.push(ms); },
    pause(v) { calls.pause.push(v); p.paused = v; return p; },
    setLoop(m) { calls.loop.push(m); p.loop = m; return p; },
    destroy: async () => { calls.destroy++; },
    play: async () => { calls.play++; p.playing = true; },
    getPrevious(remove) { return remove ? queue.previous.shift() : queue.previous[0]; },
    ...over,
  };
  return p;
}

// ─── Last.fm link flow ──────────────────────────────────────────────────────

function btnInteraction(customId, userId = "u1") {
  const log = { reply: [], editReply: [], followUp: [], deferred: 0, deferUpdate: 0 };
  return {
    log, customId, user: { id: userId },
    deferReply: async () => { log.deferred++; },
    deferUpdate: async () => { log.deferUpdate++; },
    reply: async (x) => { log.reply.push(x); },
    editReply: async (x) => { log.editReply.push(x); },
    followUp: async (x) => { log.followUp.push(x); },
  };
}

test("link flow: start shows an authorize link containing the token; unauthorized press keeps the buttons", async () => {
  respond = (q) => (q.method === "auth.getToken" ? { body: { token: "TOK1" } } : { status: 403, body: { error: 14, message: "Unauthorized Token" } });

  const start = btnInteraction("connect_lastfm");
  await link.handleLastFmButton(start);
  const row = start.log.editReply[0].components[0].toJSON().components;
  assert.equal(row[0].style, 5, "link-style button");
  assert.match(row[0].url, /last\.fm\/api\/auth\/\?.*token=TOK1/);
  assert.equal(row[1].custom_id, "connect_lastfm_done");

  const early = btnInteraction("connect_lastfm_done");
  await link.handleLastFmButton(early);
  assert.match(early.log.followUp[0].content, /hasn't received your approval/);
  assert.equal(early.log.editReply.length, 0, "message left intact so they can retry");
});

test("link flow: after approval the session key is stored, and the token cannot be reused", async () => {
  sqlLog = [];
  respond = (q) => (q.method === "auth.getToken"
    ? { body: { token: "TOK2" } }
    : { body: { session: { name: "raiden", key: "SESSIONKEY", subscriber: 0 } } });
  await link.handleLastFmButton(btnInteraction("connect_lastfm"));

  const done = btnInteraction("connect_lastfm_done");
  await link.handleLastFmButton(done);
  const insert = sqlLog.find((q) => /INSERT INTO music_connections/.test(q.sql));
  assert.deepEqual(insert.params, ["u1", "raiden", "SESSIONKEY"]);
  assert.match(done.log.editReply[0].embeds[0].toJSON().description, /Linked as \*\*raiden\*\*/);

  const again = btnInteraction("connect_lastfm_done");
  await link.handleLastFmButton(again);
  assert.match(again.log.reply[0].content, /expired/);
});

test("link flow: an expired token (15) tells the user to start over; pressing done with no pending link is handled", async () => {
  respond = (q) => (q.method === "auth.getToken" ? { body: { token: "TOK3" } } : { status: 403, body: { error: 15, message: "Token expired" } });
  await link.handleLastFmButton(btnInteraction("connect_lastfm", "u2"));
  const done = btnInteraction("connect_lastfm_done", "u2");
  await link.handleLastFmButton(done);
  assert.match(done.log.editReply[0].content, /expired/);
  assert.deepEqual(done.log.editReply[0].components, []);

  const stranger = btnInteraction("connect_lastfm_done", "never-started");
  await link.handleLastFmButton(stranger);
  assert.match(stranger.log.reply[0].content, /expired/);
});

test("link flow: Last.fm being down on start gives a friendly message, not a crash", async () => {
  respond = () => ({ status: 503, body: { error: 16, message: "temporarily unavailable" } });
  const i = btnInteraction("connect_lastfm", "u3");
  await link.handleLastFmButton(i);
  assert.match(i.log.editReply[0].content, /couldn't reach Last\.fm/);
});

test("unlink clears the stored session", async () => {
  sqlLog = [];
  const i = btnInteraction("connect_lastfm_unlink");
  await link.handleLastFmButton(i);
  assert.ok(sqlLog.some((q) => /lastfm_session_key=NULL/.test(q.sql) && q.params[0] === "u1"));
});

// ─── /music command fixes ───────────────────────────────────────────────────

function musicCall(sub, opts = {}, { voiceId = "v1", player } = {}) {
  const replies = [];
  const searches = [];
  const manager = {
    players: new Map(player ? [["g1", player]] : []),
    search: async (query, o) => { searches.push({ query, o }); return opts._results?.shift() ?? { tracks: [] }; },
    createPlayer: async () => player,
  };
  const interaction = {
    options: { getSubcommand: () => sub, getInteger: (n) => opts[n] ?? null, getString: (n) => opts[n] ?? null },
    member: { voice: { channel: voiceId ? { id: voiceId } : null }, user: { id: "u1", username: "Raiden" } },
    guild: { id: "g1", name: "G" }, channel: { id: "c1" },
    client: { manager, rest: { put: async () => {} } },
    deferReply: async () => {},
    reply: async (x) => { replies.push(x); },
    editReply: async (x) => { replies.push(x); },
  };
  return { interaction, replies, searches };
}
const text = (r) => (typeof r === "string" ? r : r.content ?? r.embeds?.[0]?.toJSON().description ?? "");

test("/music previous replays the latest previous track (was: re-queued the whole history array)", async () => {
  const player = mkPlayer();
  const y = mkTrack(2); const z = mkTrack(3);
  player.queue.previous = [y, z];
  const c = musicCall("previous", {}, { player });
  await music.execute(c.interaction);
  assert.equal(player.queue[0], y);
  assert.equal(player.queue.length, 1, "only one track re-queued");
  assert.deepEqual(player.queue.previous, [z]);
  assert.equal(player.calls.skip, 1);

  player.queue.previous = [];
  const c2 = musicCall("previous", {}, { player });
  await music.execute(c2.interaction);
  assert.match(text(c2.replies[0]), /No previous melody/);
});

test("/music seek works (was: ReferenceError on formatTime) and validates the range", async () => {
  const player = mkPlayer();
  let c = musicCall("seek", { seconds: 75 }, { player });
  await music.execute(c.interaction);
  assert.deepEqual(player.calls.seek, [75_000]);
  assert.match(text(c.replies[0]), /1:15/);

  c = musicCall("seek", { seconds: 999 }, { player });
  await music.execute(c.interaction);
  assert.match(text(c.replies[0]), /cannot seek past/);
  assert.equal(player.calls.seek.length, 1);

  player.queue.current = mkTrack(1, { isStream: true });
  c = musicCall("seek", { seconds: 5 }, { player });
  await music.execute(c.interaction);
  assert.match(text(c.replies[0]), /can't be seeked/);
});

test("people outside the bot's voice channel cannot control playback, but can still view the queue", async () => {
  const player = mkPlayer();
  for (const sub of ["skip", "stop", "pause", "previous"]) {
    const c = musicCall(sub, {}, { player, voiceId: "elsewhere" });
    await music.execute(c.interaction);
    assert.match(text(c.replies[0]), /<#v1>/, sub);
  }
  assert.equal(player.calls.skip + player.calls.destroy + player.calls.pause.length, 0);

  const q = musicCall("queue", {}, { player, voiceId: null });
  await music.execute(q.interaction);
  assert.ok(q.replies[0].embeds, "queue viewable without joining");
});

test("/music play: Spotify source uses a spsearch: prefix and falls back to YouTube Music when empty", async () => {
  const player = mkPlayer({ playing: true });
  const c = musicCall("play", { query: "blank space", type: "spsearch", _results: [{ tracks: [] }, { tracks: [mkTrack(5)], type: "SEARCH" }] }, { player });
  await music.execute(c.interaction);
  assert.equal(c.searches[0].o.source, "spsearch:");
  assert.equal(c.searches[0].o.engine, undefined);
  assert.equal(c.searches[1].o.engine, "youtube_music");
  assert.match(text(c.replies[0]), /Added/);

  const d = musicCall("play", { query: "x", type: "soundcloud", _results: [{ tracks: [mkTrack(6)], type: "SEARCH" }] }, { player });
  await music.execute(d.interaction);
  assert.equal(d.searches[0].o.engine, "soundcloud");
  assert.equal(d.searches.length, 1);
});

test("/music 247 stops the idle timer from ever firing (was: flag with no effect)", async () => {
  const player = mkPlayer({ playing: false });
  player.queue.current = null;
  session.scheduleIdleLeave({ channels: { cache: new Map() } }, player, 20);
  const c = musicCall("247", {}, { player });
  await music.execute(c.interaction);
  assert.equal(player.data.get("247"), true);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(player.calls.destroy, 0);
});

// ─── Now Performing buttons ─────────────────────────────────────────────────

function mpButton(action, { voiceId = "v1", player } = {}) {
  const out = { reply: [], update: [] };
  return {
    out,
    interaction: {
      customId: `mp:${action}`, guildId: "g1", guild: { name: "G" },
      member: { voice: { channelId: voiceId } }, user: { id: "u1" },
      client: { manager: { players: new Map(player ? [["g1", player]] : []) }, rest: { put: async () => {} } },
      reply: async (x) => { out.reply.push(x); }, update: async (x) => { out.update.push(x); },
    },
  };
}

test("buttons: toggle flips pause and the icon; loop cycles none→queue→track→none; stop destroys and removes buttons", async () => {
  const player = mkPlayer();
  let b = mpButton("toggle", { player });
  await handleMusicButton(b.interaction);
  assert.deepEqual(player.calls.pause, [true]);
  assert.equal(b.out.update[0].components[0].toJSON().components[0].emoji.name, "▶️");

  const seen = [];
  for (let i = 0; i < 3; i++) { b = mpButton("loop", { player }); await handleMusicButton(b.interaction); seen.push(player.loop); }
  assert.deepEqual(seen, ["queue", "track", "none"]);

  b = mpButton("stop", { player });
  await handleMusicButton(b.interaction);
  assert.equal(player.calls.destroy, 1);
  assert.deepEqual(b.out.update[0].components, []);
});

test("buttons: wrong voice channel is refused (ephemeral); queue peek is allowed; no player is handled", async () => {
  const player = mkPlayer();
  let b = mpButton("skip", { player, voiceId: "elsewhere" });
  await handleMusicButton(b.interaction);
  assert.match(b.out.reply[0].content, /<#v1>/);
  assert.equal(b.out.reply[0].ephemeral, true);
  assert.equal(player.calls.skip, 0);

  b = mpButton("queue", { player, voiceId: "elsewhere" });
  await handleMusicButton(b.interaction);
  assert.ok(b.out.reply[0].embeds[0]);

  b = mpButton("skip", {});
  await handleMusicButton(b.interaction);
  assert.match(b.out.reply[0].content, /silent/);
});

// ─── Autoplay & idle leave ──────────────────────────────────────────────────

function autoplayRig({ similar, searchResults }) {
  const player = mkPlayer({ playing: false });
  player.queue.current = null;
  player.queue.previous = [mkTrack(0, { title: "Seed Song", author: "Seed Artist - Topic" })];
  const searches = [];
  const client = { manager: { search: async (q, o) => { searches.push({ q, o }); return { tracks: searchResults(q) }; } } };
  respond = (q) => (q.method === "track.getSimilar" ? { body: { similartracks: { track: similar } } } : { body: {} });
  return { player, client, searches };
}

test("autoplay: picks a Last.fm-similar track, flags it, inherits the requester, and never repeats", async () => {
  const similar = [{ name: "Sim One", artist: { name: "Sim Artist" } }];
  const { player, client, searches } = autoplayRig({
    similar,
    searchResults: (q) => [{ title: "Sim One", author: "Sim Artist - Topic", identifier: "s1", requester: { id: "u1" } }],
  });
  const picked = await session.queueAutoplayTrack(client, player);
  assert.equal(picked.title, "Sim One");
  assert.equal(picked.autoplay, true);
  assert.equal(player.calls.play, 1);
  assert.equal(player.queue.length, 1);
  assert.match(searches[0].q, /Sim Artist Sim One/);
  assert.equal(searches[0].o.requester.id, "u1");

  // Same suggestion again: already in history, falls back to artist search which also yields only repeats -> null
  player.queue.length = 0; player.queue.current = null;
  const again = await session.queueAutoplayTrack(client, player);
  assert.equal(again, null);
});

test("autoplay: without Last.fm results it falls back to more songs by the same artist, skipping the seed itself", async () => {
  const { player, client } = autoplayRig({
    similar: [],
    searchResults: () => [
      { title: "Seed Song", author: "Seed Artist - Topic" },
      { title: "Another Song", author: "Seed Artist - Topic" },
    ],
  });
  const picked = await session.queueAutoplayTrack(client, player);
  assert.equal(picked.title, "Another Song");
});

test("autoplay: nothing to base a suggestion on returns null", async () => {
  const player = mkPlayer(); player.queue.previous = [];
  assert.equal(await session.queueAutoplayTrack({ manager: {} }, player), null);
});

test("idle leave: fires after the delay, is cancelled by clearIdleLeave and skipped when playing", async () => {
  const client = { channels: { cache: new Map() } };

  let p = mkPlayer({ playing: false }); p.queue.current = null;
  session.scheduleIdleLeave(client, p, 15);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(p.calls.destroy, 1);

  p = mkPlayer({ playing: false }); p.queue.current = null;
  session.scheduleIdleLeave(client, p, 15);
  session.clearIdleLeave(p);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(p.calls.destroy, 0);

  p = mkPlayer({ playing: false }); p.queue.current = null;
  session.scheduleIdleLeave(client, p, 15);
  p.playing = true; // something started meanwhile
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(p.calls.destroy, 0);
});
