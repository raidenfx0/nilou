// Run with:  node --test artifacts/discord-bot/test/motm.dashboard.test.mjs
// Drives the real dashboard router (login, Manage Server check, CSRF) with a fake Discord client and an
// in-memory database, so it needs no network, token or Postgres.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { PermissionsBitField, PermissionFlagsBits } from "discord.js";

const GUILD = "100000000000000002";   // user has Manage Server here
const NOPERM = "100000000000000003";  // user is only a member
const USER_ID = "200000000000000001";
const MANAGE = 0x20n;

const ROLE = "300000000000000001", BLACKLIST = "300000000000000002", ADMIN_ROLE = "300000000000000003", LOW_ROLE = "300000000000000004";
const TEXT = "400000000000000001", VOICE = "400000000000000002", TEXT2 = "400000000000000003", HIDDEN = "400000000000000004";
const H = 3_600_000;

let discord, app, base;
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

// in-memory stand-in for db/motm.js (same method names and shapes)
const mem = { config: null, totals: [], daily: [], channels: [], userDaily: [], userChannels: [], history: [], months: ["2026-11", "2026-10"] };
const motmDb = {
  getMotmConfig: async () => mem.config,
  upsertMotmConfig: async (guildId, s, baseline) => {
    mem.config = { guild_id: guildId, role_id: s.roleId, blacklist_role_id: s.blacklistRoleId, channel_id: s.channelId, enabled: s.enabled,
      last_awarded_month: mem.config?.last_awarded_month ?? baseline, current_winner_id: mem.config?.current_winner_id ?? null };
    return mem.config;
  },
  getActivityMonths: async () => mem.months,
  getMonthTotalsByUser: async (_g, month) => (month === "2026-11" ? mem.totals : []),
  getGuildDaily: async () => mem.daily,
  getGuildChannels: async () => mem.channels,
  getUserDaily: async () => mem.userDaily,
  getUserChannels: async () => mem.userChannels,
  getMotmHistory: async () => mem.history,
};

function fakeMember(id, { roles = [], bot = false, name = `user-${id.slice(-3)}` } = {}) {
  return { id, displayName: name, user: { id, bot, username: name, globalName: null }, roles: { cache: { has: (r) => roles.includes(r) } }, displayAvatarURL: () => `https://cdn.test/${id}.png` };
}
function fakeChannel(id, type, name, { hidden = false } = {}) {
  return { id, type, name, parentId: null, rawPosition: 0, permissionsFor: () => ({ has: () => !hidden }) };
}
const perm = (...bits) => new PermissionsBitField(bits.reduce((a, b) => a | b, 0n));

let members;
function buildGuild(id, live) {
  members = new Map();
  return {
    id, name: "Guild", ownerId: "999", memberCount: 10, premiumTier: 0, iconURL: () => null, bannerURL: () => null,
    channels: { cache: new Map([[TEXT, fakeChannel(TEXT, 0, "general")], [TEXT2, fakeChannel(TEXT2, 5, "news")], [VOICE, fakeChannel(VOICE, 2, "Lounge")], [HIDDEN, fakeChannel(HIDDEN, 0, "staff-only", { hidden: true })]]) },
    roles: { cache: new Map([
      [id, { id, name: "@everyone", position: 0, managed: false, editable: false, permissions: perm() }],
      [ROLE, { id: ROLE, name: "MOTM", position: 3, managed: false, editable: true, permissions: perm(PermissionFlagsBits.ChangeNickname), hexColor: "#ffd700" }],
      [BLACKLIST, { id: BLACKLIST, name: "Ignored", position: 2, managed: false, editable: true, permissions: perm() }],
      [ADMIN_ROLE, { id: ADMIN_ROLE, name: "Admin", position: 9, managed: false, editable: true, permissions: perm(PermissionFlagsBits.Administrator) }],
      [LOW_ROLE, { id: LOW_ROLE, name: "AboveBot", position: 8, managed: false, editable: false, permissions: perm() }],
    ]) },
    members: {
      me: { id: "bot" }, cache: members,
      fetch: async (arg) => {
        if (typeof arg === "string") {
          if (arg === USER_ID) return { permissions: { has: (b) => (live & BigInt(b)) !== 0n } };
          if (members.has(arg)) return members.get(arg);
          throw new Error("Unknown Member");
        }
        return new Map((arg.user ?? []).filter((u) => members.has(u)).map((u) => [u, members.get(u)]));
      },
    },
    scheduledEvents: { fetch: async () => new Map() },
  };
}

before(async () => {
  discord = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/oauth2/token")) res.end(JSON.stringify({ access_token: "tok", expires_in: 604800 }));
    else if (req.url.startsWith("/users/@me/guilds")) res.end(JSON.stringify([
      { id: GUILD, name: "G", icon: null, owner: false, permissions: String(MANAGE) },
      { id: NOPERM, name: "N", icon: null, owner: false, permissions: "0" },
    ]));
    else if (req.url.startsWith("/users/@me")) res.end(JSON.stringify({ id: USER_ID, username: "soda", global_name: "Soda", avatar: null }));
    else { res.statusCode = 404; res.end("{}"); }
  });
  process.env.DISCORD_API_BASE = `http://127.0.0.1:${await listen(discord)}`;
  process.env.DISCORD_CLIENT_ID = "999000000000000001";
  process.env.DISCORD_CLIENT_SECRET = "shh";

  const { createDashboard } = await import("../src/dashboard/index.js");
  const guilds = new Map([[GUILD, buildGuild(GUILD, MANAGE)], [NOPERM, buildGuild(NOPERM, 0n)]]);
  const client = {
    isReady: () => true, user: { id: "999000000000000001", username: "Nilou", displayAvatarURL: () => "x" },
    application: { id: "999000000000000001" }, ws: { ping: 1 }, commands: new Map(),
    users: { cache: new Map(), fetch: async () => null }, guilds: { cache: guilds },
  };
  const handle = createDashboard({
    client, deps: { getAllWarnings: async () => [], removeWarning: async () => {}, motm: motmDb },
    legacyApi: async (req, res) => { res.end("{}"); },
  });
  app = http.createServer((req, res) => handle(req, res).then((h) => { if (!h) { res.statusCode = 404; res.end("static"); } }));
  base = `http://127.0.0.1:${await listen(app)}`;
});
after(() => { app.close(); discord.close(); });

async function login() {
  const start = await fetch(`${base}/auth/login?next=/dashboard/${GUILD}`, { redirect: "manual" });
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const done = await fetch(`${base}/auth/callback?code=abc&state=${state}`, { redirect: "manual", headers: { cookie: start.headers.get("set-cookie").split(";")[0] } });
  return done.headers.getSetCookie().find((c) => c.startsWith("nilou_sid=")).split(";")[0];
}
let cookie;
const api = async (path, { method = "GET", body, headers = {}, guild = GUILD, auth = true } = {}) => {
  cookie ??= await login();
  const res = await fetch(`${base}/api/guild/${guild}${path}`, {
    method, body: body && JSON.stringify(body),
    headers: { ...(auth ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

// ─── access control ─────────────────────────────────────────────────────────

test("logged-out callers and members without Manage Server can't touch the Member of the Month API", async () => {
  assert.equal((await api("/motm/leaderboard", { auth: false })).status, 401);
  assert.equal((await api("/motm/config", { method: "POST", body: { roleId: ROLE }, auth: false })).status, 401);
  assert.equal((await api("/motm/leaderboard", { guild: NOPERM })).status, 403);
  assert.equal((await api("/motm/config", { method: "POST", guild: NOPERM, body: { roleId: ROLE, channelId: TEXT } })).status, 403);
});

test("writes reject cross-site requests", async () => {
  const r = await api("/motm/config", { method: "POST", body: { roleId: ROLE, channelId: TEXT }, headers: { origin: "https://evil.example" } });
  assert.equal(r.status, 403);
  assert.equal(mem.config, null);
});

test("unknown /motm paths and bad parameters are rejected cleanly", async () => {
  assert.equal((await api("/motm/nope")).status, 404);
  assert.equal((await api("/motm/user/not-an-id")).status, 404);
  const r = await api("/motm/overview?month=november");
  assert.equal(r.status, 400);
  assert.match(r.body.error ?? r.body.message ?? JSON.stringify(r.body), /2026-11/);
});

// ─── settings ───────────────────────────────────────────────────────────────

test("config: starts unconfigured and advertises the formula and the next award time", async () => {
  mem.config = null;
  const r = await api("/motm/config");
  assert.equal(r.status, 200);
  assert.equal(r.body.configured, false);
  assert.deepEqual(r.body.formula, { textWeight: 25, voiceWeight: 10 });
  assert.match(r.body.nextAwardAt, /^\d{4}-\d{2}-01T00:00:00\.000Z$/);
});

test("config: saving works, can be read back, and sets last month as the baseline", async () => {
  const r = await api("/motm/config", { method: "POST", body: { roleId: ROLE, blacklistRoleId: BLACKLIST, channelId: TEXT, enabled: true } });
  assert.equal(r.status, 200);
  assert.equal(r.body.configured, true);
  assert.deepEqual(r.body.config.roleId, ROLE);
  assert.deepEqual(r.body.problems, []);
  assert.match(mem.config.last_awarded_month, /^\d{4}-\d{2}$/);
  const again = await api("/motm/config");
  assert.deepEqual([again.body.config.blacklistRoleId, again.body.config.channelId, again.body.config.enabled], [BLACKLIST, TEXT, true]);
});

test("config: the blacklist role is optional and 'paused' is stored", async () => {
  const r = await api("/motm/config", { method: "POST", body: { roleId: ROLE, blacklistRoleId: "", channelId: TEXT2, enabled: false } });
  assert.equal(r.status, 200);
  assert.deepEqual([mem.config.blacklist_role_id, mem.config.enabled, mem.config.channel_id], [null, false, TEXT2]);
});

test("config: refuses bad input and saves nothing", async () => {
  mem.config = null;
  const cases = [
    [{ roleId: "nope", channelId: TEXT }, 400, /Pick the role/],
    [{ roleId: ROLE, channelId: VOICE }, 400, /channel from this server/],
    [{ roleId: ROLE, channelId: "999" }, 400, /channel from this server/],
    [{ roleId: GUILD, channelId: TEXT }, 400, /@everyone/],
    [{ roleId: ROLE, blacklistRoleId: ROLE, channelId: TEXT }, 400, /different from the winner role/],
    [{ roleId: ROLE, blacklistRoleId: "bad", channelId: TEXT }, 400, /blacklist role isn't valid/],
    [{ roleId: "300000000000000099", channelId: TEXT }, 400, /no longer exists/],
  ];
  for (const [body, status, pattern] of cases) {
    const r = await api("/motm/config", { method: "POST", body });
    assert.equal(r.status, status, JSON.stringify(body));
    assert.match(JSON.stringify(r.body), pattern);
  }
  assert.equal(mem.config, null);
});

test("config: you can't point announcements at a channel you yourself can't post in", async () => {
  mem.config = null;
  const r = await api("/motm/config", { method: "POST", body: { roleId: ROLE, channelId: HIDDEN } });
  assert.equal(r.status, 403);
  assert.match(JSON.stringify(r.body), /can't send messages in that channel/);
  assert.equal(mem.config, null);
});

test("config: a role with admin/moderation power can't be the automatic winner role", async () => {
  mem.config = null;
  const r = await api("/motm/config", { method: "POST", body: { roleId: ADMIN_ROLE, channelId: TEXT } });
  assert.equal(r.status, 400);
  assert.match(JSON.stringify(r.body), /Administrator/);
  assert.equal(mem.config, null);
});

test("config: a role above the bot is saved but flagged as a problem to fix", async () => {
  const r = await api("/motm/config", { method: "POST", body: { roleId: LOW_ROLE, channelId: TEXT } });
  assert.equal(r.status, 200);
  assert.match(r.body.problems.join(" "), /Manage Roles/);
});

// ─── data ───────────────────────────────────────────────────────────────────

test("overview: totals, a gap-free daily series for the whole month, and named channels", async () => {
  mem.totals = [{ userId: "u1", messages: 100, voiceMs: 2 * H }, { userId: "u2", messages: 20, voiceMs: 0 }, { userId: "idle", messages: 0, voiceMs: 0 }];
  mem.daily = [{ day: "2026-11-05", messages: 90, voiceMs: H, members: 2 }, { day: "2026-11-30", messages: 30, voiceMs: H, members: 1 }];
  mem.channels = [
    { channelId: TEXT, messages: 100, voiceMs: 0 }, { channelId: "400000000000000099", messages: 20, voiceMs: 0 },
    { channelId: VOICE, messages: 0, voiceMs: 2 * H },
  ];
  const r = await api("/motm/overview?month=2026-11");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.totals, { messages: 120, voiceMs: 2 * H, activeMembers: 2 });
  assert.equal(r.body.daily.length, 30);
  assert.equal(r.body.daily[0].day, "2026-11-01");
  assert.deepEqual(r.body.daily[0], { day: "2026-11-01", messages: 0, voiceMs: 0, members: 0 });
  assert.equal(r.body.daily[4].messages, 90);
  assert.equal(r.body.daily[29].day, "2026-11-30");
  assert.deepEqual(r.body.textChannels.map((c) => [c.name, c.messages]), [["general", 100], ["deleted channel", 20]]);
  assert.deepEqual(r.body.voiceChannels.map((c) => [c.name, c.kind]), [["Lounge", "voice"]]);
  assert.ok(r.body.months.includes("2026-10"));
});

test("overview defaults to the current month and handles a month with no data", async () => {
  const r = await api("/motm/overview");
  assert.equal(r.status, 200);
  assert.match(r.body.month, /^\d{4}-\d{2}$/);
  assert.equal(r.body.totals.activeMembers, 0);
});

test("leaderboard: formula-based points, ranks only count eligible members, ignored ones are flagged", async () => {
  mem.config = { guild_id: GUILD, role_id: ROLE, blacklist_role_id: BLACKLIST, channel_id: TEXT, enabled: true };
  mem.totals = [
    { userId: "900000000000000001", messages: 10_000, voiceMs: 0 },   // 2500 but blacklisted
    { userId: "900000000000000002", messages: 400, voiceMs: 3 * H },  // 530
    { userId: "900000000000000003", messages: 100, voiceMs: 0 },      // 250
    { userId: "900000000000000004", messages: 50, voiceMs: 0 },       // left the server
    { userId: "900000000000000005", messages: 25, voiceMs: 0 },       // 125, a bot
  ];
  for (const [id, opts] of [["900000000000000001", { roles: [BLACKLIST] }], ["900000000000000002", {}], ["900000000000000003", {}], ["900000000000000005", { bot: true }]]) {
    members.set(id, fakeMember(id, opts));
  }
  const r = await api("/motm/leaderboard?month=2026-11");
  assert.equal(r.status, 200);
  assert.equal(r.body.totalActive, 5);
  const by = Object.fromEntries(r.body.rows.map((x) => [x.id.slice(-1), x]));
  assert.deepEqual([by[1].rank, by[1].ignored], [null, "blacklisted"]);
  assert.deepEqual([by[2].rank, by[2].points, by[2].textPoints, by[2].voicePoints], [1, 530, 500, 30]);
  assert.deepEqual([by[3].rank, by[3].points], [2, 250]);
  assert.deepEqual([by[4].rank, by[4].ignored, by[4].inServer], [null, "left", false]);
  assert.deepEqual([by[5].rank, by[5].ignored], [null, "bot"]);
  assert.equal(by[2].name, "user-002");
  assert.equal(by[2].avatarUrl, "https://cdn.test/900000000000000002.png");
});

test("leaderboard: large servers are capped at 100 rows but report the true total", async () => {
  mem.totals = Array.from({ length: 150 }, (_, i) => ({ userId: String(910000000000000000 + i), messages: i + 1, voiceMs: 0 }));
  const r = await api("/motm/leaderboard?month=2026-11");
  assert.equal(r.body.shown, 100);
  assert.equal(r.body.totalActive, 150);
  assert.ok(r.body.rows.every((row, i, a) => i === 0 || a[i - 1].points >= row.points), "sorted best-first");
});

test("user detail: points breakdown, rank, per-day and per-channel activity, and past wins", async () => {
  const uid = "900000000000000002";
  mem.config = { guild_id: GUILD, role_id: ROLE, blacklist_role_id: BLACKLIST, channel_id: TEXT, enabled: true };
  mem.totals = [{ userId: uid, messages: 400, voiceMs: 3 * H }, { userId: "900000000000000003", messages: 100, voiceMs: 0 }];
  members.clear();
  members.set(uid, fakeMember(uid)); members.set("900000000000000003", fakeMember("900000000000000003"));
  mem.userDaily = [{ day: "2026-11-02", messages: 400, voiceMs: 3 * H }];
  mem.userChannels = [{ channelId: TEXT, messages: 400, voiceMs: 0 }, { channelId: VOICE, messages: 0, voiceMs: 3 * H }];
  mem.history = [{ id: 1, month: "2026-10", userId: uid, roleId: ROLE, points: 480.5, messages: 300, voiceMs: H, kind: "auto", awardedAt: new Date("2026-11-01T00:00:30Z") }];
  const r = await api(`/motm/user/${uid}?month=2026-11`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.points, { total: 530, text: 500, voice: 30 });
  assert.deepEqual([r.body.rank, r.body.messages, r.body.voiceMs, r.body.ignored], [1, 400, 3 * H, null]);
  assert.equal(r.body.daily.length, 30);
  assert.equal(r.body.daily[1].messages, 400);
  assert.deepEqual(r.body.channels.map((c) => [c.name, c.kind]), [["general", "text"], ["Lounge", "voice"]]);
  assert.deepEqual(r.body.wins, [{ month: "2026-10", points: 480.5, kind: "auto" }]);
  assert.equal(r.body.user.name, "user-002");
});

test("user detail for a blacklisted member explains why they have no rank", async () => {
  const uid = "900000000000000007";
  mem.totals = [{ userId: uid, messages: 900, voiceMs: 0 }];
  members.clear(); members.set(uid, fakeMember(uid, { roles: [BLACKLIST] }));
  mem.userDaily = []; mem.userChannels = []; mem.history = [];
  const r = await api(`/motm/user/${uid}?month=2026-11`);
  assert.deepEqual([r.body.rank, r.body.ignored, r.body.points.total], [null, "blacklisted", 750]);
});

test("history: newest awards with the winner's name, ISO dates and who got what", async () => {
  members.clear(); members.set("900000000000000002", fakeMember("900000000000000002", { name: "Winner" }));
  mem.history = [
    { id: 2, month: "2026-11", userId: "900000000000000002", roleId: ROLE, points: 530, messages: 400, voiceMs: 3 * H, kind: "auto", awardedAt: new Date("2026-12-01T00:00:20Z") },
    { id: 1, month: "2026-10", userId: "900000000000000099", roleId: ROLE, points: 100, messages: 16, voiceMs: 0, kind: "manual", awardedAt: new Date("2026-11-01T00:00:20Z") },
  ];
  const r = await api("/motm/history");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.history.map((h) => [h.month, h.user.name, h.points, h.kind]), [
    ["2026-11", "Winner", 530, "auto"], ["2026-10", "Unknown (0099)", 100, "manual"],
  ]);
  assert.equal(r.body.history[0].awardedAt, "2026-12-01T00:00:20.000Z");
});
