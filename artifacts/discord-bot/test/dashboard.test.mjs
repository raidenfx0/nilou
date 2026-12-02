// Run with:  node --test artifacts/discord-bot/test/dashboard.test.mjs
// Uses a fake Discord client + a fake Discord OAuth API, so it needs no network, token or database.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const OWNED = "100000000000000001";   // user owns it, bot present
const MANAGED = "100000000000000002"; // user has Manage Server, bot present
const NOPERM = "100000000000000003";  // user is only a member, bot present
const NOBOT = "100000000000000004";   // user is Administrator, bot NOT present
const STALE = "100000000000000005";   // OAuth says Manage Server, but the live member lost it
const USER_ID = "200000000000000001";

const MANAGE = 0x20n;
const ADMIN = 0x8n;

let discord;   // fake Discord API server
let app;       // dashboard under test
let base;
let legacyCalls;
let handle;

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

function fakeMember(bits) {
  return { permissions: { has: (bit) => (bits & BigInt(bit)) !== 0n || (bits & ADMIN) !== 0n } };
}

function fakeChannel(id, type, { hidden = false } = {}) {
  return {
    id,
    type,
    name: `chan-${id.slice(-3)}`,
    parentId: null,
    rawPosition: 0,
    permissionsFor: () => ({ has: () => !hidden }),
  };
}

// Channel ids are unique per guild: 4 + last digit of the guild id + 15 zeros-ish + n.
const chanId = (guildId, n) => `4${guildId.slice(-1)}00000000000000${n}`;

function fakeGuild(id, ownerId, liveBits) {
  const channels = new Map([
    [chanId(id, 1), fakeChannel(chanId(id, 1), 0)],
    [chanId(id, 2), fakeChannel(chanId(id, 2), 0, { hidden: true })],
    [chanId(id, 3), fakeChannel(chanId(id, 3), 4)],
  ]);
  return {
    id,
    name: `Guild ${id.slice(-1)}`,
    ownerId,
    memberCount: 42,
    premiumTier: 0,
    iconURL: () => null,
    bannerURL: () => null,
    channels: { cache: channels },
    roles: { cache: new Map([[id, { id, name: "@everyone", position: 0 }], ["300000000000000001", { id: "300000000000000001", name: "Staff", hexColor: "#ff0000", managed: false, position: 3 }]]) },
    members: {
      cache: new Map(),
      fetch: async (uid) => {
        if (uid !== USER_ID) throw new Error("Unknown Member");
        return fakeMember(liveBits);
      },
    },
    scheduledEvents: { fetch: async () => new Map() },
  };
}

before(async () => {
  // Fake Discord OAuth/REST API.
  discord = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/oauth2/token")) {
      res.end(JSON.stringify({ access_token: "tok_123", expires_in: 604800 }));
    } else if (req.url.startsWith("/users/@me/guilds")) {
      res.end(JSON.stringify([
        { id: OWNED, name: "Owned", icon: null, owner: true, permissions: "0" },
        { id: MANAGED, name: "Managed", icon: "abc", owner: false, permissions: String(MANAGE) },
        { id: NOPERM, name: "No perms", icon: null, owner: false, permissions: "0" },
        { id: NOBOT, name: "No bot", icon: null, owner: false, permissions: String(ADMIN) },
        { id: STALE, name: "Stale", icon: null, owner: false, permissions: String(MANAGE) },
      ]));
    } else if (req.url.startsWith("/users/@me")) {
      res.end(JSON.stringify({ id: USER_ID, username: "soda", global_name: "Soda", avatar: null }));
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  const discordPort = await listen(discord);
  process.env.DISCORD_API_BASE = `http://127.0.0.1:${discordPort}`;
  process.env.DISCORD_CLIENT_ID = "999000000000000001";

  const { createDashboard } = await import("../src/dashboard/index.js");

  const guilds = new Map([
    [OWNED, fakeGuild(OWNED, USER_ID, 0n)],
    [MANAGED, fakeGuild(MANAGED, "999", MANAGE)],
    [NOPERM, fakeGuild(NOPERM, "999", 0n)],
    [STALE, fakeGuild(STALE, "999", 0n)],
  ]);
  const client = {
    isReady: () => true,
    user: { id: "999000000000000001", username: "Nilou", displayAvatarURL: () => "https://example.test/nilou.png" },
    application: { id: "999000000000000001" },
    ws: { ping: 31 },
    commands: new Map([["a", 1], ["b", 2]]),
    users: { cache: new Map(), fetch: async () => null },
    guilds: { cache: guilds },
  };

  legacyCalls = [];
  const legacyApi = async (req, res) => {
    legacyCalls.push({ url: req.url, body: req.body });
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: true }));
  };

  handle = createDashboard({ client, legacyApi, deps: { getAllWarnings: async () => [], removeWarning: async () => {} } });
  app = http.createServer((req, res) => {
    handle(req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end("static");
      }
    });
  });
  base = `http://127.0.0.1:${await listen(app)}`;
});

after(() => {
  app.close();
  discord.close();
});

const noFollow = { redirect: "manual" };

async function login() {
  process.env.DISCORD_CLIENT_SECRET = "shh";
  const start = await fetch(`${base}/auth/login?next=/dashboard/${MANAGED}`, noFollow);
  assert.equal(start.status, 302);
  const location = new URL(start.headers.get("location"));
  const state = location.searchParams.get("state");
  const stateCookie = start.headers.get("set-cookie").split(";")[0];
  const done = await fetch(`${base}/auth/callback?code=abc&state=${state}`, { ...noFollow, headers: { cookie: stateCookie } });
  assert.equal(done.status, 302);
  const sid = done.headers.getSetCookie().find((c) => c.startsWith("nilou_sid=")).split(";")[0];
  return { sid, redirect: done.headers.get("location"), authorizeUrl: location };
}

const json = (cookie, extra = {}) => ({ ...extra, headers: { cookie, "content-type": "application/json", ...extra.headers } });

test("public stats need no login and expose only aggregates", async () => {
  const res = await fetch(`${base}/api/public/stats`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.guilds, 4);
  assert.equal(body.commands, 2);
  assert.equal(body.members, 168);
  assert.ok(!("tickets" in body));
});

test("public events JSON endpoint stays accessible without login", async () => {
  const res = await fetch(`${base}/api/events/${OWNED}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const body = await res.json();
  assert.ok(Array.isArray(body));
  const missing = await fetch(`${base}/api/events/${NOBOT}`);
  assert.equal(missing.status, 404);
});

test("everything else rejects anonymous callers, including the old open endpoints", async () => {
  for (const path of ["/api/me", `/api/guild/${OWNED}`, "/api/stats", "/api/triggers", "/api/support", "/api/guilds"]) {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 401, path);
  }
  const post = await fetch(`${base}/api/support/config`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(post.status, 401);
});

test("login needs the client secret and builds a correct authorize URL", async () => {
  delete process.env.DISCORD_CLIENT_SECRET;
  const missing = await fetch(`${base}/auth/login`, noFollow);
  assert.equal(missing.status, 503);

  process.env.DISCORD_CLIENT_SECRET = "shh";
  const res = await fetch(`${base}/auth/login?next=//evil.example`, noFollow);
  assert.equal(res.status, 302);
  const url = new URL(res.headers.get("location"));
  assert.equal(url.origin + url.pathname, "https://discord.com/oauth2/authorize");
  assert.equal(url.searchParams.get("scope"), "identify guilds");
  assert.equal(url.searchParams.get("client_id"), "999000000000000001");
  assert.match(url.searchParams.get("redirect_uri"), /\/auth\/callback$/);
  const cookie = res.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.ok(decodeURIComponent(cookie).includes("|/dashboard;"), "open redirect target must be replaced");
  assert.ok(!decodeURIComponent(cookie).includes("evil"));
});

test("callback rejects a wrong or missing state (CSRF) and never sets a session", async () => {
  process.env.DISCORD_CLIENT_SECRET = "shh";
  const start = await fetch(`${base}/auth/login`, noFollow);
  const stateCookie = start.headers.get("set-cookie").split(";")[0];

  const bad = await fetch(`${base}/auth/callback?code=abc&state=nope`, { ...noFollow, headers: { cookie: stateCookie } });
  assert.equal(bad.headers.get("location"), "/?login=state");
  assert.ok(!bad.headers.getSetCookie().some((c) => c.startsWith("nilou_sid=")));

  const none = await fetch(`${base}/auth/callback?code=abc&state=nope`, noFollow);
  assert.equal(none.headers.get("location"), "/?login=state");
});

test("after login, /api/me lists only servers the user can manage", async () => {
  const { sid, redirect } = await login();
  assert.equal(redirect, `/dashboard/${MANAGED}`);
  const me = await (await fetch(`${base}/api/me`, { headers: { cookie: sid } })).json();
  assert.equal(me.user.username, "soda");
  const ids = me.guilds.map((g) => g.id);
  assert.deepEqual(new Set(ids), new Set([OWNED, MANAGED, NOBOT, STALE]));
  assert.ok(!ids.includes(NOPERM));
  const byId = Object.fromEntries(me.guilds.map((g) => [g.id, g]));
  assert.equal(byId[OWNED].botPresent, true);
  assert.equal(byId[NOBOT].botPresent, false);
  assert.match(byId[NOBOT].inviteUrl, /guild_id=100000000000000004/);
  assert.equal(me.guilds[0].botPresent, true, "servers with the bot are listed first");
  assert.ok(!("accessToken" in me.user));
});

test("server endpoints re-check Manage Server live against Discord", async () => {
  const { sid } = await login();
  assert.equal((await fetch(`${base}/api/guild/${OWNED}`, { headers: { cookie: sid } })).status, 200);
  assert.equal((await fetch(`${base}/api/guild/${MANAGED}/config`, { headers: { cookie: sid } })).status, 200);
  assert.equal((await fetch(`${base}/api/guild/${NOPERM}`, { headers: { cookie: sid } })).status, 403);
  assert.equal((await fetch(`${base}/api/guild/${STALE}`, { headers: { cookie: sid } })).status, 403, "stale OAuth permissions must not be trusted");
  assert.equal((await fetch(`${base}/api/guild/${NOBOT}`, { headers: { cookie: sid } })).status, 404);
  assert.equal((await fetch(`${base}/api/guild/123`, { headers: { cookie: sid } })).status, 404);
});

test("writes are forwarded with the guild id taken from the URL, not the body", async () => {
  const { sid } = await login();
  legacyCalls.length = 0;
  const channelId = chanId(MANAGED, 1);
  const res = await fetch(`${base}/api/guild/${MANAGED}/welcome`, {
    method: "POST",
    ...json(sid),
    body: JSON.stringify({ guildId: OWNED, channelId, title: "Hi", message: "Welcome {user}", color: "#112233", thumbnail: "avatar" }),
  });
  assert.equal(res.status, 200);
  assert.equal(legacyCalls.length, 1);
  assert.equal(legacyCalls[0].url, "/api/welcome/update");
  assert.equal(legacyCalls[0].body.guildId, MANAGED);
  assert.equal(legacyCalls[0].body.color, "#112233");
});

test("a channel from another server is refused", async () => {
  const { sid } = await login();
  legacyCalls.length = 0;
  const foreign = chanId(OWNED, 1);
  const res = await fetch(`${base}/api/guild/${MANAGED}/welcome`, { method: "POST", ...json(sid), body: JSON.stringify({ channelId: foreign }) });
  assert.equal(res.status, 400);
  assert.equal(legacyCalls.length, 0);
});

test("cross-site, non-JSON and oversized writes are blocked", async () => {
  const { sid } = await login();
  legacyCalls.length = 0;
  const channelId = chanId(MANAGED, 1);
  const body = JSON.stringify({ channelId });

  const cross = await fetch(`${base}/api/guild/${MANAGED}/welcome`, { method: "POST", ...json(sid, { headers: { origin: "https://evil.example" } }), body });
  assert.equal(cross.status, 403);

  const site = await fetch(`${base}/api/guild/${MANAGED}/welcome`, { method: "POST", ...json(sid, { headers: { "sec-fetch-site": "cross-site" } }), body });
  assert.equal(site.status, 403);

  const form = await fetch(`${base}/api/guild/${MANAGED}/welcome`, { method: "POST", headers: { cookie: sid, "content-type": "text/plain" }, body });
  assert.equal(form.status, 415);

  const big = await fetch(`${base}/api/guild/${MANAGED}/welcome`, { method: "POST", ...json(sid), body: JSON.stringify({ channelId, message: "x".repeat(300 * 1024) }) });
  assert.equal(big.status, 413);

  assert.equal(legacyCalls.length, 0);
});

test("the dashboard user must be able to post in the channel they pick", async () => {
  const { sid } = await login();
  legacyCalls.length = 0;
  const hidden = chanId(MANAGED, 2);
  const visible = chanId(MANAGED, 1);
  const post = (channelId) => fetch(`${base}/api/guild/${MANAGED}/embed`, { method: "POST", ...json(sid), body: JSON.stringify({ channelId, title: "T", description: "D" }) });
  assert.equal((await post(hidden)).status, 403);
  assert.equal(legacyCalls.length, 0);
  assert.equal((await post(visible)).status, 200);
  assert.equal(legacyCalls[0].url, "/api/send-embed");
});

test("legacy endpoints stay unreachable even when signed in", async () => {
  const { sid } = await login();
  for (const path of ["/api/support/config", "/api/send-embed", "/api/logging/update", "/api/triggers"]) {
    const res = await fetch(`${base}${path}`, { method: path.endsWith("s") ? "GET" : "POST", ...json(sid), ...(path.endsWith("s") ? {} : { body: "{}" }) });
    assert.equal(res.status, 404, path);
  }
});

test("logout ends the session", async () => {
  const { sid } = await login();
  const out = await fetch(`${base}/auth/logout`, { headers: { cookie: sid }, ...noFollow });
  assert.equal(out.status, 302);
  assert.match(out.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await fetch(`${base}/api/me`, { headers: { cookie: sid } })).status, 401);
});
