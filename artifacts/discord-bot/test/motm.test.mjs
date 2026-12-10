// Run with:  node --test artifacts/discord-bot/test/motm.test.mjs
// Scoring, date maths, the activity collector and the monthly award, using fakes (no Discord, no database).
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelType } from "discord.js";

const score = await import("../src/utils/motmScore.js");
const { createActivityTracker } = await import("../src/utils/activityTracker.js");
const award = await import("../src/utils/motmAward.js");

const H = 3_600_000;

// ─── formula ────────────────────────────────────────────────────────────────

test("formula: sqrt(messages) x 25 + voice hours x 10", () => {
  assert.equal(score.scorePoints(100, 0).total, 250);
  assert.equal(score.scorePoints(0, 2 * H).total, 20);
  assert.equal(score.scorePoints(400, 3 * H).total, 530);   // 20x25 + 3x10
  assert.equal(score.scorePoints(0, 0).total, 0);
  const s = score.scorePoints(361, 1.1 * H);
  assert.equal(score.formatPoints(s.text), "475.00");
  assert.equal(score.formatPoints(s.voice), "11.00");
});

test("formula: diminishing returns - 100x the messages is only 10x the text points", () => {
  assert.equal(score.scorePoints(10_000, 0).text / score.scorePoints(100, 0).text, 10);
  // ...and a heavy chatter still beats a voice-only member at a normal level of voice use
  assert.ok(score.scorePoints(900, 0).total > score.scorePoints(0, 50 * H).total);
});

test("formula: bad input never produces NaN or negatives", () => {
  for (const bad of [undefined, null, NaN, -5, "x"]) {
    const s = score.scorePoints(bad, bad);
    assert.equal(s.total, 0);
  }
});

test("formatting", () => {
  assert.equal(score.formatPoints(486.0612), "486.06");
  assert.equal(score.formatPoints(1234.5), "1,234.50");
  assert.equal(score.formatPoints(0), "0.00");
  assert.equal(score.formatDuration(45_000_000), "12h 30m");
  assert.equal(score.formatDuration(90_000), "1m");
  assert.equal(score.formatDuration(0), "0m");
  assert.equal(score.formatCount(1234567), "1,234,567");
});

test("ranking is deterministic: points, then messages, then voice, then id", () => {
  const ranked = score.rankMembers([
    { userId: "5", messages: 100, voiceMs: 0 },        // 250
    { userId: "3", messages: 0, voiceMs: 25 * H },     // 250 (ties on points, fewer messages)
    { userId: "2", messages: 100, voiceMs: 0 },        // 250 (ties with 5 fully, lower id first)
    { userId: "9", messages: 1, voiceMs: 0 },
  ]);
  assert.deepEqual(ranked.map((r) => r.userId), ["2", "5", "3", "9"]);
});

// ─── dates ──────────────────────────────────────────────────────────────────

test("month helpers (UTC) including year rollover", () => {
  assert.equal(score.prevMonthKey(Date.UTC(2027, 0, 15)), "2026-12");
  assert.equal(score.prevMonthKey(Date.UTC(2026, 11, 1)), "2026-11");
  assert.equal(score.monthKey(Date.UTC(2026, 11, 31, 23, 59, 59)), "2026-12");
  assert.deepEqual(score.monthBounds("2026-12"), { start: "2026-12-01", end: "2027-01-01" });
  assert.deepEqual(score.monthBounds("2026-02"), { start: "2026-02-01", end: "2026-03-01" });
  assert.equal(score.monthLabel("2026-11"), "November 2026");
  assert.equal(score.nextMonthStartMs(Date.UTC(2026, 10, 20)), Date.UTC(2026, 11, 1));
  assert.equal(score.isMonthKey("2026-13"), false);
  assert.equal(score.isMonthKey("2026-1"), false);
  assert.equal(score.isMonthKey("2026-11"), true);
  assert.throws(() => score.monthBounds("nope"), RangeError);
});

test("splitByUtcDay puts time across midnight / month end on the right days", () => {
  const t = Date.UTC(2026, 10, 30, 23, 55, 0);                     // 23:55 on Nov 30
  assert.deepEqual(score.splitByUtcDay(t, t + 10 * 60_000), [
    { day: "2026-11-30", ms: 5 * 60_000 },
    { day: "2026-12-01", ms: 5 * 60_000 },
  ]);
  assert.deepEqual(score.splitByUtcDay(t, t), []);
  const long = score.splitByUtcDay(Date.UTC(2026, 10, 1, 12), Date.UTC(2026, 10, 3, 12));
  assert.deepEqual(long.map((p) => p.day), ["2026-11-01", "2026-11-02", "2026-11-03"]);
  assert.equal(long.reduce((n, p) => n + p.ms, 0), 48 * H);
});

// ─── collector ──────────────────────────────────────────────────────────────

function trackerRig(startMs = Date.UTC(2026, 10, 10, 12, 0, 0)) {
  let clock = startMs;
  const writes = [];
  let failNext = false;
  const db = { addActivityBatch: async (rows) => { if (failNext) { failNext = false; throw new Error("db down"); } writes.push(...rows); } };
  const tracker = createActivityTracker({ db, now: () => clock, log: { error() {} } });
  const advance = (ms) => { clock += ms; };
  // Move time forward the way production does: the 30s flush timer keeps settling voice sessions.
  const pass = async (ms) => { for (let left = ms; left > 0; left -= 30_000) { clock += Math.min(30_000, left); await tracker.flush(); } };
  return { tracker, writes, advance, pass, now: () => clock, failOnce: () => { failNext = true; } };
}
const msg = (over = {}) => ({ guildId: "g", channelId: "c1", author: { id: "u1", bot: false }, createdTimestamp: Date.UTC(2026, 10, 10, 12), ...over });
const vstate = (over = {}) => ({ id: "u1", channelId: "v1", guild: { id: "g", afkChannelId: "afk" }, member: { user: { bot: false } }, ...over });

test("collector: counts human messages per user/channel/day and ignores bots, webhooks, system and DMs", async () => {
  const r = trackerRig();
  assert.equal(r.tracker.recordMessage(msg()), true);
  r.tracker.recordMessage(msg());
  r.tracker.recordMessage(msg({ channelId: "c2" }));
  assert.equal(r.tracker.recordMessage(msg({ author: { id: "b", bot: true } })), false);
  assert.equal(r.tracker.recordMessage(msg({ webhookId: "w" })), false);
  assert.equal(r.tracker.recordMessage(msg({ system: true })), false);
  assert.equal(r.tracker.recordMessage(msg({ guildId: null })), false);
  await r.tracker.flush();
  const byChannel = Object.fromEntries(r.writes.map((w) => [w.channelId, w.messages]));
  assert.deepEqual(byChannel, { c1: 2, c2: 1 });
  assert.equal(r.writes[0].day, "2026-11-10");
});

test("collector: a message is dated by when it was sent, not when it was flushed", async () => {
  const r = trackerRig(Date.UTC(2026, 11, 1, 0, 0, 5));
  r.tracker.recordMessage(msg({ createdTimestamp: Date.UTC(2026, 10, 30, 23, 59, 59) }));
  await r.tracker.flush();
  assert.equal(r.writes[0].day, "2026-11-30");
});

test("collector: voice time is credited to the channel they were in, across moves and leaves", async () => {
  const r = trackerRig();
  r.tracker.onVoiceStateUpdate(vstate({ channelId: null, member: null }), vstate({ channelId: "v1" }), r.now());   // join v1
  await r.pass(10 * 60_000);
  r.tracker.onVoiceStateUpdate(vstate({ channelId: "v1" }), vstate({ channelId: "v2" }), r.now());                 // move to v2
  await r.pass(5 * 60_000);
  r.tracker.onVoiceStateUpdate(vstate({ channelId: "v2" }), vstate({ channelId: null }), r.now());                 // leave
  await r.pass(60 * 60_000);                                                                                       // time after leaving must not count
  await r.tracker.flush();
  const by = {};
  for (const w of r.writes) by[w.channelId] = (by[w.channelId] ?? 0) + w.voiceMs;   // many 30s rows per channel: sum them
  assert.deepEqual(by, { v1: 10 * 60_000, v2: 5 * 60_000 });
  assert.equal(r.tracker.stats().sessions, 0);
});

test("collector: periodic flushes keep crediting a user who stays in voice", async () => {
  const r = trackerRig();
  r.tracker.onVoiceStateUpdate(vstate({ channelId: null }), vstate(), r.now());
  r.advance(30_000); await r.tracker.flush();
  r.advance(30_000); await r.tracker.flush();
  assert.equal(r.writes.reduce((n, w) => n + w.voiceMs, 0), 60_000);
});

test("collector: AFK channel, bots, and members we can't identify are not counted", async () => {
  const r = trackerRig();
  r.tracker.onVoiceStateUpdate(vstate({ channelId: null }), vstate({ channelId: "afk" }), r.now());
  r.tracker.onVoiceStateUpdate(vstate({ id: "bot", channelId: null }), vstate({ id: "bot", member: { user: { bot: true } } }), r.now());
  r.tracker.onVoiceStateUpdate(vstate({ id: "ghost", channelId: null }), vstate({ id: "ghost", member: null }), r.now());
  r.advance(10 * 60_000);
  await r.tracker.flush();
  assert.equal(r.writes.length, 0);
});

test("collector: moving into the AFK channel stops the clock", async () => {
  const r = trackerRig();
  r.tracker.onVoiceStateUpdate(vstate({ channelId: null }), vstate(), r.now());
  r.advance(60_000);
  r.tracker.onVoiceStateUpdate(vstate(), vstate({ channelId: "afk" }), r.now());
  r.advance(30 * 60_000);
  await r.tracker.flush();
  assert.equal(r.writes.reduce((n, w) => n + w.voiceMs, 0), 60_000);
});

test("collector: a session that crosses UTC midnight (month end) is split between the two days", async () => {
  const r = trackerRig(Date.UTC(2026, 10, 30, 23, 58, 0));
  r.tracker.onVoiceStateUpdate(vstate({ channelId: null }), vstate(), r.now());
  r.advance(2 * 60_000);  r.tracker.flush(); await r.tracker.flush();
  r.advance(3 * 60_000);  await r.tracker.flush();
  const by = {};
  for (const w of r.writes) by[w.day] = (by[w.day] ?? 0) + w.voiceMs;
  assert.deepEqual(by, { "2026-11-30": 2 * 60_000, "2026-12-01": 3 * 60_000 });
});

test("collector: a long stall is capped instead of crediting hours of phantom voice time", async () => {
  const r = trackerRig();
  r.tracker.onVoiceStateUpdate(vstate({ channelId: null }), vstate(), r.now());
  r.advance(3 * H);
  await r.tracker.flush();
  assert.equal(r.writes.reduce((n, w) => n + w.voiceMs, 0), 5 * 60_000);
});

test("collector: people already in voice at startup are picked up", async () => {
  const r = trackerRig();
  const guild = { id: "g", afkChannelId: "afk", voiceStates: { cache: new Map([
    ["u1", vstate({ id: "u1", channelId: "v1" })],
    ["u2", vstate({ id: "u2", channelId: "afk" })],
    ["b1", vstate({ id: "b1", member: { user: { bot: true } } })],
  ]) } };
  assert.equal(r.tracker.seedVoiceSessions({ guilds: { cache: new Map([["g", guild]]) } }, r.now()), 1);
  r.advance(120_000); await r.tracker.flush();
  assert.deepEqual(r.writes.map((w) => [w.userId, w.voiceMs]), [["u1", 120_000]]);
});

test("collector: a failed write is kept and retried, nothing is lost or double counted", async () => {
  const r = trackerRig();
  r.tracker.recordMessage(msg());
  r.failOnce();
  assert.equal(await r.tracker.flush(), 0);
  r.tracker.recordMessage(msg());                  // arrives while the earlier batch is waiting
  assert.equal(await r.tracker.flush(), 1);
  assert.equal(r.writes.reduce((n, w) => n + w.messages, 0), 2);
  assert.equal(await r.tracker.flush(), 0, "nothing left to write");
});

// ─── monthly award ──────────────────────────────────────────────────────────

const GUILD = "g1", ROLE = "role1", BL = "blacklist1", CHAN = "chan1";
const DEC_1 = Date.UTC(2026, 11, 1, 0, 0, 5);   // just after midnight on the 1st: November is due

function world({ totals, bots = [], left = [], blacklisted = [], holders = [], config = {}, roleEditable = true, chanOk = true, now = DEC_1 } = {}) {
  const sent = [];
  const log = { log() {}, warn() {}, error() {} };
  const roles = new Map([[ROLE, { id: ROLE, name: "Member of the Month", managed: false, get editable() { return roleEditable; } }], [BL, { id: BL, name: "Ignored" }]]);
  const members = new Map();
  const makeMember = (id) => {
    const has = new Set();
    if (blacklisted.includes(id)) has.add(BL);
    if (holders.includes(id)) has.add(ROLE);
    const m = {
      id, user: { id, bot: bots.includes(id) }, roleOps: [],
      roles: {
        cache: { has: (r) => has.has(r) },
        add: async (role) => { if (m.failAdd) { m.failAdd = false; throw new Error("Discord hiccup"); } has.add(role.id); m.roleOps.push(["add", role.id]); },
        remove: async (role) => { has.delete(role.id); m.roleOps.push(["remove", role.id]); },
      },
      displayAvatarURL: () => `https://cdn/${id}.png`,
    };
    return m;
  };
  for (const t of totals) if (!left.includes(t.userId)) members.set(t.userId, makeMember(t.userId));
  for (const id of holders) if (!members.has(id)) members.set(id, makeMember(id));

  const channel = { id: CHAN, type: ChannelType.GuildText, toString: () => `<#${CHAN}>`,
    permissionsFor: () => ({ has: () => chanOk }), send: async (m) => { sent.push(m); } };
  const guild = {
    id: GUILD, name: "Test Server", members: {
      me: { id: "bot" },
      cache: members,
      fetch: async (arg) => {
        if (typeof arg === "string") { if (!members.has(arg)) throw new Error("Unknown Member"); return members.get(arg); }
        return new Map(arg.user.filter((id) => members.has(id)).map((id) => [id, members.get(id)]));
      },
    },
    roles: { cache: roles }, channels: { cache: new Map([[CHAN, channel]]) },
  };
  guild.members.cache.get = members.get.bind(members);

  const state = {
    config: { guild_id: GUILD, role_id: ROLE, blacklist_role_id: BL, channel_id: CHAN, enabled: true, last_awarded_month: "2026-10", current_winner_id: null, ...config },
    history: [],
  };
  const db = {
    getMotmConfig: async () => ({ ...state.config }),
    listEnabledMotmConfigs: async () => (state.config.enabled ? [{ ...state.config }] : []),
    getMonthTotalsByUser: async (_g, month) => (month === "2026-11" || month === "2026-12" ? totals : []),
    claimAward: async (_g, month) => { await Promise.resolve(); if (state.config.last_awarded_month === month) return null; const previous = state.config.last_awarded_month; state.config.last_awarded_month = month; return { previous }; },
    releaseAward: async (_g, month, previous) => { if (state.config.last_awarded_month === month) state.config.last_awarded_month = previous; },
    setCurrentWinner: async (_g, id) => { state.config.current_winner_id = id; },
    addMotmHistory: async (_g, row) => { state.history.push(row); },
  };
  const client = { guilds: { cache: new Map([[GUILD, guild]]) } };
  return { client, guild, db, state, sent, members, log, now };
}
const T = (userId, messages, voiceH = 0) => ({ userId, messages, voiceMs: Math.round(voiceH * H) });

test("award: top eligible member gets the role, an announcement, and a history record", async () => {
  const w = world({ totals: [T("a", 400, 3), T("b", 100, 0), T("c", 25, 0)] });
  const res = await award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log });
  assert.equal(res.status, "awarded");
  assert.equal(res.month, "2026-11");
  assert.deepEqual(w.members.get("a").roleOps, [["add", ROLE]]);
  assert.equal(w.state.config.current_winner_id, "a");
  assert.equal(w.state.history.length, 1);
  assert.deepEqual(w.state.history[0], { month: "2026-11", userId: "a", roleId: ROLE, points: 530, messages: 400, voiceMs: 3 * H, kind: "auto" });

  const post = w.sent[0];
  assert.equal(post.content, "<@a>");
  assert.deepEqual(post.allowedMentions, { users: ["a"], roles: [] });
  const embed = post.embeds[0].toJSON();
  assert.equal(embed.title, "🏆 Member of the Month · November 2026");
  assert.equal(embed.description,
    `<@a> had the most server activity and earned **530.00 points**!\nWe're giving them the <@&${ROLE}> role for this month.`);
  assert.deepEqual(embed.fields.slice(0, 3).map((f) => f.value), ["400\n+500.00 pts", "3h 0m\n+30.00 pts", "**530.00** pts"]);
  assert.match(embed.fields[3].value, /🥈 <@b> · 250\.00 pts\n🥉 <@c> · 125\.00 pts/);
});

test("award: blacklisted, departed and bot accounts never win, even with the most points", async () => {
  const w = world({
    totals: [T("blk", 10_000), T("gone", 9_000), T("bot", 8_000), T("real", 100)],
    blacklisted: ["blk"], left: ["gone"], bots: ["bot"],
  });
  const res = await award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log });
  assert.equal(res.status, "awarded");
  assert.equal(res.winner.userId, "real");
  assert.deepEqual(w.members.get("blk").roleOps, []);
});

test("award: the blacklist applies retroactively - un-blacklisting makes them eligible again", async () => {
  const totals = [T("top", 900), T("other", 100)];
  const a = world({ totals, blacklisted: ["top"] });
  assert.equal((await award.getStandings(a.guild, a.state.config, "2026-11", { db: a.db })).eligible[0].userId, "other");
  const b = world({ totals, blacklisted: [] });
  assert.equal((await award.getStandings(b.guild, b.state.config, "2026-11", { db: b.db })).eligible[0].userId, "top");
});

test("award: the role is temporary - last month's winner loses it, and a repeat winner keeps it", async () => {
  const w = world({ totals: [T("new", 400), T("old", 100)], holders: ["old"], config: { current_winner_id: "old" } });
  await award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log });
  assert.deepEqual(w.members.get("old").roleOps, [["remove", ROLE]]);
  assert.deepEqual(w.members.get("new").roleOps, [["add", ROLE]]);

  const again = world({ totals: [T("old", 400), T("x", 1)], holders: ["old"], config: { current_winner_id: "old" } });
  await award.runAward(again.client, GUILD, { db: again.db, now: DEC_1, log: again.log });
  assert.ok(!again.members.get("old").roleOps.some(([op]) => op === "remove"), "must not strip a repeat winner");
});

test("award: runs once per month - repeats and concurrent ticks do nothing", async () => {
  const w = world({ totals: [T("a", 400)] });
  const results = await Promise.all(Array.from({ length: 5 }, () => award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log })));
  assert.equal(results.filter((r) => r.status === "awarded").length, 1);
  assert.equal(results.filter((r) => r.status === "already_awarded").length, 4);
  assert.equal(w.sent.length, 1);
  assert.equal(w.state.history.length, 1);
});

test("award: a Discord failure releases the month so the next attempt succeeds", async () => {
  const w = world({ totals: [T("a", 400)] });
  w.members.get("a").failAdd = true;
  const first = await award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log });
  assert.equal(first.status, "failed");
  assert.equal(w.state.config.last_awarded_month, "2026-10", "claim released");
  assert.equal(w.sent.length, 0, "no announcement for a role that wasn't given");
  const second = await award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log });
  assert.equal(second.status, "awarded");
  assert.equal(w.sent.length, 1);
});

test("award: a failed announcement does not undo or repeat the award", async () => {
  const w = world({ totals: [T("a", 400)] });
  w.guild.channels.cache.get(CHAN).send = async () => { throw new Error("Missing Access"); };
  const res = await award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log });
  assert.equal(res.status, "awarded");
  assert.equal(res.announced, false);
  assert.equal((await award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log })).status, "already_awarded");
});

test("award: bad setup is reported and does NOT use up the month", async () => {
  const w = world({ totals: [T("a", 400)], roleEditable: false, chanOk: false });
  const res = await award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log });
  assert.equal(res.status, "misconfigured");
  assert.equal(res.problems.length, 2);
  assert.match(res.problems.join(" "), /Manage Roles/);
  assert.match(res.problems.join(" "), /Embed Links/);
  assert.equal(w.state.config.last_awarded_month, "2026-10");
});

test("award: a month with no activity awards nobody but still retires last month's winner", async () => {
  const w = world({ totals: [], holders: ["old"], config: { current_winner_id: "old" } });
  const res = await award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log });
  assert.equal(res.status, "no_winner");
  assert.deepEqual(w.members.get("old").roleOps, [["remove", ROLE]]);
  assert.equal(w.state.config.current_winner_id, null);
  assert.equal(w.sent.length, 0);
});

test("award: paused servers are skipped by the schedule, but /motm award (manual) still works", async () => {
  const w = world({ totals: [T("a", 400)], config: { enabled: false } });
  assert.equal((await award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log })).status, "disabled");
  const manual = await award.runAward(w.client, GUILD, { kind: "manual", db: w.db, now: DEC_1, log: w.log });
  assert.equal(manual.status, "awarded");
  assert.equal(manual.month, "2026-12", "manual = this month so far");
  assert.equal(w.state.history[0].kind, "manual");
  assert.equal(w.state.config.last_awarded_month, "2026-10", "manual awards never consume the scheduled one");
  assert.match(w.sent[0].embeds[0].toJSON().title, /December 2026 · so far$/);
});

test("award: unconfigured servers are ignored", async () => {
  const w = world({ totals: [], config: { role_id: null } });
  assert.equal((await award.runAward(w.client, GUILD, { db: w.db, now: DEC_1, log: w.log })).status, "not_configured");
  assert.equal((await award.runAward(w.client, "nope", { db: w.db, now: DEC_1, log: w.log })).status, "no_guild");
});

test("setup validation explains each problem", () => {
  const w = world({ totals: [] });
  assert.deepEqual(award.validateMotmSetup(w.guild, { roleId: ROLE, blacklistRoleId: BL, channelId: CHAN }), []);
  const same = award.validateMotmSetup(w.guild, { roleId: ROLE, blacklistRoleId: ROLE, channelId: CHAN });
  assert.match(same[0], /different from the winner role/);
  const everyone = award.validateMotmSetup(w.guild, { roleId: GUILD, channelId: CHAN });
  assert.equal(everyone.length, 1);
  assert.match(award.validateMotmSetup(w.guild, { roleId: "gone", channelId: "gone" }).join(" "), /role no longer exists[\s\S]*channel no longer exists/);
});

test("scheduler: awards due servers once, skips done ones, and backs off after a problem", async () => {
  const w = world({ totals: [T("a", 400)] });
  let t = DEC_1;
  const sched = award.startMotmScheduler(w.client, { db: w.db, now: () => t, log: w.log, intervalMs: 1e9, firstRunMs: 1e9 });
  await sched.tick();
  assert.equal(w.sent.length, 1);
  await sched.tick();
  assert.equal(w.sent.length, 1, "already awarded this month");

  // next month a server with a broken role: reported once, then left alone for 10 minutes
  const bad = world({ totals: [T("a", 400)], roleEditable: false });
  let warned = 0;
  bad.log.warn = () => { warned++; };
  const s2 = award.startMotmScheduler(bad.client, { db: bad.db, now: () => t, log: bad.log, intervalMs: 1e9, firstRunMs: 1e9 });
  await s2.tick(); await s2.tick(); await s2.tick();
  assert.equal(warned, 1);
  t += 11 * 60_000;
  await s2.tick();
  assert.equal(warned, 2);
  sched.stop(); s2.stop();
});

test("scheduler: catches up after downtime on the 1st, but never awards before the month turns", async () => {
  const w = world({ totals: [T("a", 400)] });
  let t = Date.UTC(2026, 10, 30, 23, 59, 0);        // still November: November isn't due yet... but October is
  w.state.config.last_awarded_month = "2026-10";    // October already done
  const s = award.startMotmScheduler(w.client, { db: w.db, now: () => t, log: w.log, intervalMs: 1e9, firstRunMs: 1e9 });
  await s.tick();
  assert.equal(w.sent.length, 0);
  t = Date.UTC(2026, 11, 4, 9, 0, 0);               // bot was down at midnight; back on the 4th
  await s.tick();
  assert.equal(w.sent.length, 1);
  assert.equal(w.state.history[0].month, "2026-11");
  s.stop();
});
