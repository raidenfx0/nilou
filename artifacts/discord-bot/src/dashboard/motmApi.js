/**
 * Member of the Month: dashboard API.
 *
 *   GET  /api/guild/:id/motm/config
 *   GET  /api/guild/:id/motm/overview?month=YYYY-MM
 *   GET  /api/guild/:id/motm/leaderboard?month=YYYY-MM
 *   GET  /api/guild/:id/motm/user/:userId?month=YYYY-MM
 *   GET  /api/guild/:id/motm/history
 *   POST /api/guild/:id/motm/config   { roleId, blacklistRoleId, channelId, enabled }
 *
 * Authorisation (Manage Server), CSRF and rate limiting are handled by the caller
 * (dashboard/index.js) before anything here runs.
 */
import { ChannelType } from "discord.js";
import {
  scorePoints, rankMembers, monthBounds, monthKey, prevMonthKey, isMonthKey, nextMonthStartMs,
  TEXT_WEIGHT, VOICE_WEIGHT,
} from "../utils/motmScore.js";
import { getStandings, resolveMembers, inspectMotmSetup, MAX_CANDIDATES } from "../utils/motmAward.js";

const LEADERBOARD_ROWS = 100;
const VOICE_TYPES = new Set([ChannelType.GuildVoice, ChannelType.GuildStageVoice]);

// Load the database layer on first use so this module stays cheap to import (and testable).
const lazyDb = new Proxy({}, {
  get: (_, fn) => async (...args) => (await import("../db/motm.js"))[fn](...args),
});

export function createMotmApi({ client, HttpError, snowflake, requireChannel, assertCanPost, db = lazyDb, now = Date.now }) {
  const monthParam = (url) => {
    const m = url.searchParams.get("month");
    if (!m) return monthKey(now());
    if (!isMonthKey(m)) throw new HttpError(400, "Month must look like 2026-11.");
    return m;
  };

  const person = (id, member) => {
    const user = member?.user ?? client.users?.cache?.get(id);
    return {
      id,
      name: member?.displayName || user?.globalName || user?.username || `Unknown (${id.slice(-4)})`,
      avatarUrl: (member ?? user)?.displayAvatarURL?.({ extension: "png", size: 64 }) ?? null,
      inServer: Boolean(member),
    };
  };

  const channelInfo = (guild, id, row) => {
    const c = guild.channels.cache.get(id);
    return {
      id,
      name: c?.name ?? "deleted channel",
      kind: c ? (VOICE_TYPES.has(c.type) ? "voice" : "text") : "unknown",
      messages: row.messages,
      voiceMs: row.voiceMs,
    };
  };

  /** Every day of the month, with zeros where nothing happened, so charts have no gaps. */
  function fillDays(month, rows, empty) {
    const { start, end } = monthBounds(month);
    const byDay = new Map(rows.map((r) => [r.day, r]));
    const out = [];
    for (let t = Date.parse(`${start}T00:00:00Z`); t < Date.parse(`${end}T00:00:00Z`); t += 86_400_000) {
      const day = new Date(t).toISOString().slice(0, 10);
      out.push({ ...empty, ...(byDay.get(day) ?? {}), day });
    }
    return out;
  }

  const monthsList = async (guildId) => {
    const set = new Set([monthKey(now()), ...(await db.getActivityMonths(guildId))]);
    return [...set].sort().reverse();
  };

  // ── reads ────────────────────────────────────────────────────────────────

  async function configView(guild) {
    const cfg = await db.getMotmConfig(guild.id);
    const settings = cfg
      ? { roleId: cfg.role_id, blacklistRoleId: cfg.blacklist_role_id, channelId: cfg.channel_id, enabled: cfg.enabled }
      : null;
    const { fatal, warnings } = settings?.roleId && settings.channelId
      ? inspectMotmSetup(guild, settings)
      : { fatal: [], warnings: [] };
    return {
      configured: Boolean(cfg?.role_id && cfg?.channel_id),
      config: cfg && {
        ...settings,
        lastAwardedMonth: cfg.last_awarded_month,
        currentWinnerId: cfg.current_winner_id,
      },
      problems: [...fatal, ...warnings],
      formula: { textWeight: TEXT_WEIGHT, voiceWeight: VOICE_WEIGHT },
      currentMonth: monthKey(now()),
      nextAwardAt: new Date(nextMonthStartMs(now())).toISOString(),
    };
  }

  async function overview(guild, month) {
    const [totals, daily, channels, months] = await Promise.all([
      db.getMonthTotalsByUser(guild.id, month),
      db.getGuildDaily(guild.id, month),
      db.getGuildChannels(guild.id, month, 200),
      monthsList(guild.id),
    ]);
    const active = totals.filter((t) => t.messages > 0 || t.voiceMs > 0);
    const rows = channels.map((c) => channelInfo(guild, c.channelId, c));
    return {
      month,
      months,
      totals: {
        messages: active.reduce((n, t) => n + t.messages, 0),
        voiceMs: active.reduce((n, t) => n + t.voiceMs, 0),
        activeMembers: active.length,
      },
      daily: fillDays(month, daily, { messages: 0, voiceMs: 0, members: 0 }),
      textChannels: rows.filter((c) => c.messages > 0).sort((a, b) => b.messages - a.messages).slice(0, 8),
      voiceChannels: rows.filter((c) => c.voiceMs > 0).sort((a, b) => b.voiceMs - a.voiceMs).slice(0, 8),
    };
  }

  async function leaderboard(guild, month) {
    const cfg = await db.getMotmConfig(guild.id);
    const blacklist = cfg?.blacklist_role_id || null;
    const ranked = rankMembers(await db.getMonthTotalsByUser(guild.id, month)).filter((r) => r.total > 0);
    const slice = ranked.slice(0, LEADERBOARD_ROWS);
    const members = await resolveMembers(guild, slice.map((r) => r.userId));

    let rank = 0;
    const rows = slice.map((r) => {
      const member = members.get(r.userId);
      let ignored = null;
      if (!member) ignored = "left";
      else if (member.user?.bot) ignored = "bot";
      else if (blacklist && member.roles.cache.has(blacklist)) ignored = "blacklisted";
      return {
        ...person(r.userId, member),
        rank: ignored ? null : ++rank,
        ignored,
        messages: r.messages,
        voiceMs: r.voiceMs,
        textPoints: r.text,
        voicePoints: r.voice,
        points: r.total,
      };
    });
    return { month, totalActive: ranked.length, shown: rows.length, blacklistRoleId: blacklist, rows };
  }

  async function history(guild) {
    const rows = await db.getMotmHistory(guild.id, 24);
    const members = await resolveMembers(guild, [...new Set(rows.map((r) => r.userId))].slice(0, MAX_CANDIDATES));
    return {
      history: rows.map((r) => ({
        ...r,
        awardedAt: r.awardedAt instanceof Date ? r.awardedAt.toISOString() : r.awardedAt,
        user: person(r.userId, members.get(r.userId)),
      })),
    };
  }

  async function userDetail(guild, userId, month) {
    const cfg = await db.getMotmConfig(guild.id);
    const [totals, daily, channels, wins] = await Promise.all([
      db.getMonthTotalsByUser(guild.id, month),
      db.getUserDaily(guild.id, userId, month),
      db.getUserChannels(guild.id, userId, month, 15),
      db.getMotmHistory(guild.id, 100),
    ]);
    const mine = totals.find((t) => t.userId === userId);
    const s = scorePoints(mine?.messages ?? 0, mine?.voiceMs ?? 0);
    const { eligible, ignored } = await getStandings(guild, cfg, month, { db, limit: MAX_CANDIDATES });
    const idx = eligible.findIndex((r) => r.userId === userId);
    const members = await resolveMembers(guild, [userId]);

    return {
      month,
      user: person(userId, members.get(userId)),
      points: { total: s.total, text: s.text, voice: s.voice },
      messages: s.messages,
      voiceMs: s.voiceMs,
      rank: idx >= 0 ? idx + 1 : null,
      ignored: ignored.find((r) => r.userId === userId)?.reason ?? null,
      daily: fillDays(month, daily, { messages: 0, voiceMs: 0 }),
      channels: channels.map((c) => channelInfo(guild, c.channelId, c)),
      wins: wins.filter((w) => w.userId === userId).map((w) => ({ month: w.month, points: w.points, kind: w.kind })),
    };
  }

  /** Returns a response body for a GET under /motm, or null if the path isn't ours. */
  async function get(guild, rest, url) {
    if (rest === "/motm/config") return configView(guild);
    if (rest === "/motm/overview") return overview(guild, monthParam(url));
    if (rest === "/motm/leaderboard") return leaderboard(guild, monthParam(url));
    if (rest === "/motm/history") return history(guild);
    const m = rest.match(/^\/motm\/user\/(\d{17,20})$/);
    if (m) return userDetail(guild, m[1], monthParam(url));
    return null;
  }

  // ── write ────────────────────────────────────────────────────────────────

  async function saveConfig(guild, session, body) {
    const roleId = String(body.roleId ?? "");
    if (!snowflake(roleId)) throw new HttpError(400, "Pick the role to give the winner.");
    const blacklistRoleId = body.blacklistRoleId ? String(body.blacklistRoleId) : null;
    if (blacklistRoleId && !snowflake(blacklistRoleId)) throw new HttpError(400, "That blacklist role isn't valid.");
    const channel = requireChannel(guild, body.channelId, "Announcement channel", { textOnly: true });
    await assertCanPost(guild, session, channel);

    const settings = { roleId, blacklistRoleId, channelId: channel.id, enabled: body.enabled !== false };
    const { fatal } = inspectMotmSetup(guild, settings);
    if (fatal.length) throw new HttpError(400, fatal.join(" "));

    // A server setting this up mid-month starts at the next 1st: mark last month as handled.
    await db.upsertMotmConfig(guild.id, settings, prevMonthKey(now()));
    return { ok: true, ...(await configView(guild)) };
  }

  return { get, saveConfig };
}
