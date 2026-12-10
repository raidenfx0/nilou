// Run with:  node --test artifacts/discord-bot/test/motm.command.test.mjs
// /motm against the REAL discord.js builders, with fake interactions and an in-memory stand-in for the database.
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelType, ComponentType, PermissionFlagsBits, PermissionsBitField } from "discord.js";

process.env.DATABASE_URL = "postgres://nobody@127.0.0.1:1/none";   // never connected: pool.query is replaced below
const { pool } = await import("../src/db/index.js");

const db = { config: null, totals: [], months: [], userChannels: [], upserts: [] };
pool.query = async (sql, params) => {
  if (/FROM motm_config WHERE guild_id/.test(sql)) return { rows: db.config ? [db.config] : [] };
  if (/INSERT INTO motm_config/.test(sql)) {
    db.config = { guild_id: params[0], role_id: params[1], blacklist_role_id: params[2], channel_id: params[3], enabled: params[4],
      last_awarded_month: db.config?.last_awarded_month ?? params[5], current_winner_id: db.config?.current_winner_id ?? null };
    db.upserts.push(params);
    return { rows: [db.config] };
  }
  if (/UPDATE motm_config SET current_winner_id/.test(sql)) { if (db.config) db.config.current_winner_id = params[1]; return { rows: [] }; }
  if (/GROUP BY user_id/.test(sql)) return { rows: db.totals.map((t) => ({ user_id: t.userId, messages: String(t.messages), voice_ms: String(t.voiceMs) })) };
  if (/SELECT DISTINCT substr/.test(sql)) return { rows: db.months.map((month) => ({ month })) };
  if (/GROUP BY channel_id/.test(sql)) return { rows: db.userChannels.map((c) => ({ channel_id: c.channelId, messages: String(c.messages), voice_ms: String(c.voiceMs) })) };
  throw new Error("unexpected SQL in test: " + String(sql).slice(0, 90));
};

const motm = await import("../src/commands/motm.js");
const H = 3_600_000;

// ─── fakes ──────────────────────────────────────────────────────────────────

function fakeGuild({ blacklisted = [], missing = [] } = {}) {
  const roles = new Map([
    ["R1", { id: "R1", name: "Member of the Month", managed: false, editable: true }],
    ["R2", { id: "R2", name: "Ignored", managed: false, editable: true }],
    ["G", { id: "G", name: "@everyone", managed: false, editable: false }],
    ["MAN", { id: "MAN", name: "Booster", managed: true, editable: false }],
    ["LOW", { id: "LOW", name: "Too High", managed: false, editable: false }],
    ["ADM", { id: "ADM", name: "Admin", managed: false, editable: true, permissions: new PermissionsBitField(PermissionFlagsBits.Administrator) }],
    ["MOD", { id: "MOD", name: "Mod", managed: false, editable: true, permissions: new PermissionsBitField(PermissionFlagsBits.BanMembers) }],
  ]);
  const channel = (id, type = ChannelType.GuildText, ok = true) => ({ id, type, toString: () => `<#${id}>`, permissionsFor: () => ({ has: () => ok }) });
  const channels = new Map([["C1", channel("C1")], ["VOICE", channel("VOICE", ChannelType.GuildVoice)], ["NOSEND", channel("NOSEND", ChannelType.GuildText, false)]]);
  const members = new Map();
  const mk = (id) => ({ id, user: { id, bot: false }, roles: { cache: { has: (r) => blacklisted.includes(id) && r === "R2" } }, displayAvatarURL: () => "https://x/a.png" });
  const guild = { id: "G", name: "Test", roles: { cache: roles }, channels: { cache: channels },
    members: { me: { id: "bot" }, cache: members, fetch: async (a) => new Map((a.user ?? []).filter((id) => !missing.includes(id)).map((id) => [id, members.get(id) ?? mk(id)])) } };
  return { guild, members, mk };
}

function interaction(sub, { options = {}, admin = true, g = fakeGuild(), fields = null } = {}) {
  const calls = { reply: [], editReply: [], deferReply: [], showModal: [], followUp: [], respond: [] };
  return {
    calls, guild: g.guild, guildId: "G", customId: "motm:setup",
    inGuild: () => true,
    client: { guilds: { cache: new Map([["G", g.guild]]) } },
    user: { id: "me", username: "Raiden", displayName: "Raiden", bot: false, displayAvatarURL: () => "https://x/u.png" },
    member: { guild: { id: "G" }, permissions: { has: (p) => admin && p === PermissionFlagsBits.Administrator }, roles: { cache: { has: () => false } } },
    options: {
      getSubcommand: () => sub,
      getString: (n) => options[n] ?? null,
      getUser: (n) => options[n] ?? null,
      getFocused: () => options.focused ?? "",
    },
    fields,
    reply: async (x) => { calls.reply.push(x); }, editReply: async (x) => { calls.editReply.push(x); },
    deferReply: async (x) => { calls.deferReply.push(x); }, showModal: async (m) => { calls.showModal.push(m); },
    followUp: async (x) => { calls.followUp.push(x); }, respond: async (x) => { calls.respond.push(x); },
  };
}
const text = (x) => (typeof x === "string" ? x : x.content ?? "");
const embedOf = (x) => x.embeds[0].toJSON();

// ─── definition ─────────────────────────────────────────────────────────────

test("command definition: five subcommands, month options autocomplete", () => {
  const json = motm.data.toJSON();
  assert.equal(json.name, "motm");
  assert.deepEqual(json.options.map((o) => o.name), ["setup", "leaderboard", "stats", "preview", "award"]);
  const month = json.options.find((o) => o.name === "leaderboard").options[0];
  assert.equal(month.autocomplete, true);
});

// ─── /motm setup (modal) ────────────────────────────────────────────────────

test("/motm setup opens a modal with role, blacklist-role and channel pickers + a status select", async () => {
  db.config = null;
  const i = interaction("setup");
  await motm.execute(i);
  const modal = i.calls.showModal[0].toJSON();
  assert.equal(modal.custom_id, "motm:setup");
  const labels = modal.components;
  assert.equal(labels.length, 4);
  assert.ok(labels.every((l) => l.type === ComponentType.Label));
  const comps = labels.map((l) => l.component);
  assert.deepEqual(comps.map((c) => [c.custom_id, c.type]), [
    ["role", ComponentType.RoleSelect], ["blacklist", ComponentType.RoleSelect],
    ["channel", ComponentType.ChannelSelect], ["status", ComponentType.StringSelect],
  ]);
  assert.deepEqual([comps[0].required, comps[1].required, comps[2].required], [true, false, true]);
  assert.equal(comps[1].min_values, 0, "blacklist is optional");
  assert.deepEqual(comps[2].channel_types, [ChannelType.GuildText, ChannelType.GuildAnnouncement]);
  assert.ok(labels.every((l) => l.label.length <= 45), "label limit");
});

test("/motm setup pre-fills the current settings when run again", async () => {
  db.config = { guild_id: "G", role_id: "R1", blacklist_role_id: "R2", channel_id: "C1", enabled: false };
  const i = interaction("setup");
  await motm.execute(i);
  const comps = i.calls.showModal[0].toJSON().components.map((l) => l.component);
  assert.deepEqual(comps[0].default_values, [{ id: "R1", type: "role" }]);
  assert.deepEqual(comps[1].default_values, [{ id: "R2", type: "role" }]);
  assert.deepEqual(comps[2].default_values, [{ id: "C1", type: "channel" }]);
  assert.deepEqual(comps[3].options.map((o) => [o.value, !!o.default]), [["on", false], ["off", true]]);
});

test("setup, preview and award are admin-only; leaderboard and stats are open to everyone", async () => {
  for (const sub of ["setup", "preview", "award"]) {
    const i = interaction(sub, { admin: false });
    await motm.execute(i);
    assert.match(text(i.calls.reply[0]), /Only Nilou's chosen admins/, sub);
    assert.equal(i.calls.showModal.length + i.calls.deferReply.length, 0, sub);
  }
  db.config = null; db.totals = [];
  const lb = interaction("leaderboard", { admin: false });
  await motm.execute(lb);
  assert.equal(lb.calls.deferReply.length, 1);
});

function submit({ role = "R1", blacklist = null, channel = "C1", status = "on", g } = {}) {
  const roleOf = (id) => (id ? { first: () => ({ id }) } : { first: () => undefined });
  return interaction("setup", {
    g,
    fields: {
      getSelectedRoles: (name) => roleOf(name === "role" ? role : blacklist),
      getSelectedChannels: () => roleOf(channel),
      getStringSelectValues: () => [status],
    },
  });
}

test("saving setup stores the settings and baselines last month (so a mid-month setup starts at the next 1st)", async () => {
  db.config = null; db.upserts = [];
  const i = submit({ blacklist: "R2" });
  assert.equal(await motm.handleMotmModal(i), true);
  const [guildId, roleId, blacklistId, channelId, enabled, baseline] = db.upserts[0];
  assert.deepEqual([guildId, roleId, blacklistId, channelId, enabled], ["G", "R1", "R2", "C1", true]);
  assert.match(baseline, /^\d{4}-\d{2}$/);
  const e = embedOf(i.calls.reply[0]);
  assert.equal(e.title, "✅ Member of the Month saved");
  assert.deepEqual(e.fields.slice(0, 4).map((f) => f.value), ["<@&R1>", "<@&R2>", "<#C1>", "Enabled"]);
  assert.match(e.fields.find((f) => f.name === "Next award").value, /<t:\d+:F>/);
  assert.ok(!e.fields.some((f) => /Needs attention/.test(f.name)));
  assert.equal(i.calls.reply[0].ephemeral, true);
});

test("an optional blacklist role can be left empty, and 'Paused' is saved", async () => {
  db.config = null; db.upserts = [];
  await motm.handleMotmModal(submit({ blacklist: null, status: "off" }));
  assert.deepEqual([db.upserts[0][2], db.upserts[0][4]], [null, false]);
});

test("setup refuses nonsense (@everyone, integration roles, same role twice, voice channel) and saves nothing", async () => {
  for (const [args, pattern] of [
    [{ role: "G" }, /@everyone/],
    [{ role: "MAN" }, /managed by an integration/],
    [{ role: "R1", blacklist: "R1" }, /different from the winner role/],
    [{ channel: "VOICE" }, /isn't a text channel/],
  ]) {
    db.config = null; db.upserts = [];
    const i = submit(args);
    await motm.handleMotmModal(i);
    assert.match(embedOf(i.calls.reply[0]).description, pattern);
    assert.equal(db.upserts.length, 0);
  }
});

test("setup refuses a role with admin or moderation power, so the bot can't hand out power automatically", async () => {
  for (const [role, perm] of [["ADM", /Administrator/], ["MOD", /Ban Members/]]) {
    db.config = null; db.upserts = [];
    const i = submit({ role });
    await motm.handleMotmModal(i);
    assert.match(embedOf(i.calls.reply[0]).description, perm);
    assert.equal(db.upserts.length, 0);
  }
});

test("fixable problems (role above the bot, no channel permissions) are saved with a clear warning", async () => {
  db.config = null; db.upserts = [];
  const i = submit({ role: "LOW", channel: "NOSEND" });
  await motm.handleMotmModal(i);
  assert.equal(db.upserts.length, 1);
  const warn = embedOf(i.calls.reply[0]).fields.find((f) => /Needs attention/.test(f.name)).value;
  assert.match(warn, /Manage Roles/);
  assert.match(warn, /Embed Links/);
});

test("a non-admin can't submit the setup modal either", async () => {
  const i = submit(); i.member.permissions.has = () => false;
  db.upserts = [];
  await motm.handleMotmModal(i);
  assert.match(text(i.calls.reply[0]), /Only Nilou's chosen admins/);
  assert.equal(db.upserts.length, 0);
});

test("other modals are ignored", async () => {
  const i = submit(); i.customId = "motm:other";
  assert.equal(await motm.handleMotmModal(i), false);
});

// ─── views ──────────────────────────────────────────────────────────────────

test("/motm leaderboard ranks by the formula, skips blacklisted members, and doesn't ping anyone", async () => {
  db.config = { guild_id: "G", role_id: "R1", blacklist_role_id: "R2", channel_id: "C1", enabled: true };
  db.totals = [
    { userId: "blk", messages: 10_000, voiceMs: 0 },
    { userId: "a", messages: 400, voiceMs: 3 * H },     // 530
    { userId: "b", messages: 100, voiceMs: 0 },          // 250
  ];
  const i = interaction("leaderboard", { g: fakeGuild({ blacklisted: ["blk"] }) });
  await motm.execute(i);
  const out = i.calls.editReply[0];
  const e = embedOf(out);
  assert.match(e.description, /🥇 <@a> · \*\*530\.00\*\* pts\n╰ 💬 400 · 🎙️ 3h 0m/);
  assert.match(e.description, /🥈 <@b> · \*\*250\.00\*\* pts/);
  assert.ok(!e.description.includes("blk"));
  assert.match(e.fields[0].value, /3 members active/);
  assert.deepEqual(out.allowedMentions, { parse: [] });
});

test("/motm leaderboard handles an empty month and a bad month string", async () => {
  db.config = null; db.totals = [];
  const empty = interaction("leaderboard");
  await motm.execute(empty);
  assert.match(embedOf(empty.calls.editReply[0]).description, /No activity recorded/);
  const bad = interaction("leaderboard", { options: { month: "november" } });
  await motm.execute(bad);
  assert.match(text(bad.calls.reply[0]), /YYYY-MM/);
});

test("/motm stats shows the points breakdown and rank; blacklisted members see why they're unranked", async () => {
  db.config = { guild_id: "G", role_id: "R1", blacklist_role_id: "R2", channel_id: "C1", enabled: true };
  db.totals = [{ userId: "a", messages: 400, voiceMs: 3 * H }, { userId: "me", messages: 100, voiceMs: 0 }];
  db.userChannels = [{ channelId: "c9", messages: 100, voiceMs: 0 }];
  const i = interaction("stats", { options: { user: null } });
  await motm.execute(i);
  const e = embedOf(i.calls.editReply[0]);
  assert.equal(e.title, "250.00 points");
  assert.deepEqual(e.fields.slice(0, 3).map((f) => f.value), ["100\n+250.00 pts", "0m\n+0.00 pts", "#2"]);
  assert.match(e.fields[3].value, /<#c9> · 100 msgs/);

  const blocked = interaction("stats", { g: fakeGuild({ blacklisted: ["me"] }) });
  await motm.execute(blocked);
  assert.equal(embedOf(blocked.calls.editReply[0]).fields[2].value, "Ignored (blacklisted)");
});

test("/motm stats for a bot, and for someone with no activity", async () => {
  const bot = interaction("stats", { options: { user: { id: "b", bot: true } } });
  await motm.execute(bot);
  assert.match(text(bot.calls.reply[0]), /Bots aren't part/);
  db.totals = [];
  const none = interaction("stats");
  await motm.execute(none);
  const e = embedOf(none.calls.editReply[0]);
  assert.equal(e.title, "0.00 points");
  assert.equal(e.fields[2].value, "Not ranked yet");
});

test("month autocomplete lists months with data (newest first) plus this month, filtered by what's typed", async () => {
  db.months = ["2026-10", "2026-09"];
  const i = interaction("leaderboard", { options: { focused: "" } });
  await motm.autocomplete(i);
  const names = i.calls.respond[0].map((c) => c.name);
  assert.ok(names.includes("October 2026") && names.includes("September 2026"));
  assert.equal(i.calls.respond[0][0].value >= i.calls.respond[0].at(-1).value, true, "newest first");
  const typed = interaction("leaderboard", { options: { focused: "sept" } });
  await motm.autocomplete(typed);
  assert.deepEqual(typed.calls.respond[0].map((c) => c.value), ["2026-09"]);
});

// ─── admin tools ────────────────────────────────────────────────────────────

test("/motm preview before setup, with no activity, and with a winner", async () => {
  db.config = null;
  const a = interaction("preview"); await motm.execute(a);
  assert.match(text(a.calls.editReply[0]), /isn't set up yet/);

  db.config = { guild_id: "G", role_id: "R1", blacklist_role_id: "R2", channel_id: "C1", enabled: true }; db.totals = [];
  const b = interaction("preview"); await motm.execute(b);
  assert.match(text(b.calls.editReply[0]), /no winner/);

  db.totals = [{ userId: "a", messages: 400, voiceMs: 3 * H }, { userId: "b", messages: 100, voiceMs: 0 }];
  const c = interaction("preview"); await motm.execute(c);
  const out = c.calls.editReply[0];
  assert.match(out.content, /Preview.*<#C1>/);
  assert.match(embedOf(out).description, /<@a> had the most server activity and earned \*\*530\.00 points\*\*/);
  assert.deepEqual(out.allowedMentions, { parse: [] }, "a preview must never ping");
  assert.equal(c.calls.deferReply[0].ephemeral, true);
});

test("/motm award explains what's wrong instead of failing silently", async () => {
  db.config = null;
  const a = interaction("award"); await motm.execute(a);
  assert.match(text(a.calls.editReply[0]), /isn't set up yet/);

  db.config = { guild_id: "G", role_id: "LOW", blacklist_role_id: null, channel_id: "C1", enabled: true };
  const b = interaction("award"); await motm.execute(b);
  assert.match(text(b.calls.editReply[0]), /can't award yet[\s\S]*Manage Roles/);

  db.config = { guild_id: "G", role_id: "R1", blacklist_role_id: null, channel_id: "C1", enabled: true }; db.totals = [];
  const c = interaction("award"); await motm.execute(c);
  assert.match(text(c.calls.editReply[0]), /Nobody has eligible activity/);
});
