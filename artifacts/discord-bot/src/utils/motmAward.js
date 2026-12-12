/**
 * Member of the Month: ranking, the monthly award, and the scheduler.
 *
 * On the 1st of each month (UTC) every configured server gets:
 *   1. last month's standings, with bots, people who left and blacklisted members removed
 *   2. the previous winner's role taken away (the role is temporary: one month)
 *   3. the role given to the new winner
 *   4. an announcement in the configured channel
 *
 * Safe to restart or run twice: the month is claimed atomically in the database
 * before anything happens, and released again if the award fails part-way so the
 * next tick retries it.
 */
import { EmbedBuilder, ChannelType, PermissionFlagsBits } from "discord.js";
import { NILOU_RED, FOOTER_MAIN } from "../theme.js";
import {
  rankMembers, formatPoints, formatDuration, formatCount, monthLabel,
  monthKey, prevMonthKey, nextMonthStartMs,
} from "./motmScore.js";

// Load the database layer on first use so this module stays cheap to import (and testable).
const lazyDb = new Proxy({}, {
  get: (_, fn) => async (...args) => (await import("../db/motm.js"))[fn](...args),
});

/** At most this many ranked members are looked up when searching for eligible ones. */
export const MAX_CANDIDATES = 60;
const RETRY_AFTER_FAILURE_MS = 10 * 60_000;
const TEXT_CHANNEL_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

// The role is handed out automatically, so it must be a cosmetic/perk role. Otherwise anyone who
// can edit these settings could make the bot give out admin-level power to whoever chats the most.
const POWERFUL_PERMISSIONS = [
  ["Administrator", PermissionFlagsBits.Administrator],
  ["Manage Server", PermissionFlagsBits.ManageGuild],
  ["Manage Roles", PermissionFlagsBits.ManageRoles],
  ["Manage Channels", PermissionFlagsBits.ManageChannels],
  ["Manage Webhooks", PermissionFlagsBits.ManageWebhooks],
  ["Kick Members", PermissionFlagsBits.KickMembers],
  ["Ban Members", PermissionFlagsBits.BanMembers],
  ["Timeout Members", PermissionFlagsBits.ModerateMembers],
];

// ─── Settings validation ─────────────────────────────────────────────────────

const powerfulPermissionsOf = (role) =>
  POWERFUL_PERMISSIONS.filter(([, bit]) => role.permissions?.has?.(bit)).map(([name]) => name);

/**
 * Check a set of settings. `fatal` problems mean the settings make no sense and
 * shouldn't be saved (e.g. @everyone as the role); `warnings` are fixable later
 * (e.g. the bot's role needs to move up) but still stop awards until fixed.
 */
export function inspectMotmSetup(guild, { roleId, blacklistRoleId, channelId }) {
  const fatal = [];
  const warnings = [];

  const role = roleId ? guild.roles.cache.get(roleId) : null;
  if (!role) fatal.push("The Member of the Month role no longer exists.");
  else if (role.id === guild.id) fatal.push("The @everyone role can't be used as the winner role.");
  else if (role.managed) fatal.push(`**${role.name}** is managed by an integration, so it can't be given to members.`);
  else if (powerfulPermissionsOf(role).length) {
    fatal.push(`**${role.name}** grants ${powerfulPermissionsOf(role).join(", ")}. This role is given out automatically, so pick a cosmetic role without moderation or admin permissions.`);
  } else if (!role.editable) {
    warnings.push(`I can't manage **${role.name}**. Give me the Manage Roles permission and move my highest role above it (Server Settings → Roles).`);
  }

  if (blacklistRoleId) {
    if (blacklistRoleId === roleId) fatal.push("The blacklist role must be different from the winner role.");
    else if (!guild.roles.cache.has(blacklistRoleId)) warnings.push("The blacklist role no longer exists, so nobody is being ignored.");
  }

  const channel = channelId ? guild.channels.cache.get(channelId) : null;
  if (!channel) fatal.push("The announcement channel no longer exists.");
  else if (!TEXT_CHANNEL_TYPES.has(channel.type)) fatal.push(`${channel} isn't a text channel.`);
  else {
    const perms = channel.permissionsFor(guild.members.me);
    const need = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
    if (!perms || !need.every((p) => perms.has(p))) {
      warnings.push(`I need **View Channel**, **Send Messages** and **Embed Links** in ${channel}.`);
    }
  }
  return { fatal, warnings };
}

/** Everything that would stop an award from working, as human-readable sentences. */
export function validateMotmSetup(guild, settings) {
  const { fatal, warnings } = inspectMotmSetup(guild, settings);
  return [...fatal, ...warnings];
}

// ─── Ranking ─────────────────────────────────────────────────────────────────

export async function resolveMembers(guild, ids) {
  const found = new Map();
  const missing = [];
  for (const id of ids) {
    const cached = guild.members.cache.get(id);
    if (cached) found.set(id, cached);
    else missing.push(id);
  }
  if (missing.length) {
    try {
      const fetched = await guild.members.fetch({ user: missing });
      for (const [id, m] of fetched) found.set(id, m);
    } catch {
      for (const id of missing) {
        const m = await guild.members.fetch(id).catch(() => null);
        if (m) found.set(id, m);
      }
    }
  }
  return found;
}

/**
 * Rank a month and split it into eligible members (best first, up to `limit`) and
 * everyone who was skipped, with the reason. Only the top MAX_CANDIDATES are looked up.
 */
export async function getStandings(guild, config, month, { db = lazyDb, limit = 10 } = {}) {
  const totals = await db.getMonthTotalsByUser(guild.id, month);
  const ranked = rankMembers(totals).filter((r) => r.total > 0);
  const candidates = ranked.slice(0, MAX_CANDIDATES);
  const members = await resolveMembers(guild, candidates.map((r) => r.userId));
  const blacklist = config?.blacklist_role_id || null;

  const eligible = [];
  const ignored = [];
  for (const r of candidates) {
    const member = members.get(r.userId);
    let reason = null;
    if (!member) reason = "left";
    else if (member.user?.bot) reason = "bot";
    else if (blacklist && member.roles.cache.has(blacklist)) reason = "blacklisted";

    if (reason) ignored.push({ ...r, reason });
    else if (eligible.length < limit) eligible.push({ ...r, member });
  }
  return { eligible, ignored, activeMembers: ranked.length };
}

// ─── Announcement ────────────────────────────────────────────────────────────

const PLACE = ["🥈", "🥉", "4.", "5."];

export function buildAnnouncement({ winner, roleId, month, runnersUp = [], kind = "auto" }) {
  const suffix = kind === "manual" ? " · so far" : "";
  const embed = new EmbedBuilder()
    .setColor(NILOU_RED)
    .setTitle(`🏆 Member of the Month · ${monthLabel(month)}${suffix}`)
    .setDescription(
      `<@${winner.userId}> had the most server activity and earned **${formatPoints(winner.total)} points**!\n` +
      `We're giving them the <@&${roleId}> role for this month.`,
    )
    .addFields(
      { name: "💬 Messages", value: `${formatCount(winner.messages)}\n+${formatPoints(winner.text)} pts`, inline: true },
      { name: "🎙️ Voice time", value: `${formatDuration(winner.voiceMs)}\n+${formatPoints(winner.voice)} pts`, inline: true },
      { name: "⭐ Total", value: `**${formatPoints(winner.total)}** pts`, inline: true },
    )
    .setFooter(FOOTER_MAIN)
    .setTimestamp();

  if (runnersUp.length) {
    embed.addFields({
      name: "Runners-up",
      value: runnersUp.map((r, i) => `${PLACE[i] ?? `${i + 2}.`} <@${r.userId}> · ${formatPoints(r.total)} pts`).join("\n"),
    });
  }
  const avatar = winner.member?.displayAvatarURL?.({ size: 256 });
  if (avatar) embed.setThumbnail(avatar);

  return {
    content: `<@${winner.userId}>`,
    embeds: [embed],
    // Ping only the winner; the role mention in the embed never notifies anyone.
    allowedMentions: { users: [winner.userId], roles: [] },
  };
}

// ─── The award ───────────────────────────────────────────────────────────────

async function swapOutPreviousWinner(guild, role, previousId, newId, log) {
  if (!previousId || previousId === newId) return;
  const prev = guild.members.cache.get(previousId) ?? await guild.members.fetch(previousId).catch(() => null);
  if (prev?.roles.cache.has(role.id)) {
    await prev.roles.remove(role, "Member of the Month: new month").catch((e) =>
      log.warn?.(`⚠️ Member of the Month: couldn't remove the role from ${previousId}: ${e.message}`));
  }
}

/**
 * Award the role for a server.
 *   kind "auto"   - last month's winner, claimed once per month (the scheduled run)
 *   kind "manual" - this month so far, no claim (used by /motm award)
 * Resolves with { status, ... }. It never throws.
 */
export async function runAward(client, guildId, { kind = "auto", now = Date.now(), db = lazyDb, log = console } = {}) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return { status: "no_guild" };

  const config = await db.getMotmConfig(guildId);
  if (!config?.role_id || !config.channel_id) return { status: "not_configured" };
  if (kind === "auto" && !config.enabled) return { status: "disabled" };

  const problems = validateMotmSetup(guild, {
    roleId: config.role_id, blacklistRoleId: config.blacklist_role_id, channelId: config.channel_id,
  });
  if (problems.length) return { status: "misconfigured", problems };

  const month = kind === "auto" ? prevMonthKey(now) : monthKey(now);

  let claim = null;
  if (kind === "auto") {
    claim = await db.claimAward(guildId, month);
    if (!claim) return { status: "already_awarded", month };
  }

  try {
    const role = guild.roles.cache.get(config.role_id);
    const { eligible } = await getStandings(guild, config, month, { db, limit: 4 });
    const winner = eligible[0];

    // The role is temporary: whoever held it last month hands it over.
    await swapOutPreviousWinner(guild, role, config.current_winner_id, winner?.userId ?? null, log);

    if (!winner) {
      await db.setCurrentWinner(guildId, null);
      return { status: "no_winner", month };
    }

    await winner.member.roles.add(role, `Member of the Month: ${monthLabel(month)}`);
    await db.addMotmHistory(guildId, {
      month, userId: winner.userId, roleId: role.id, points: winner.total,
      messages: winner.messages, voiceMs: winner.voiceMs, kind,
    });
    await db.setCurrentWinner(guildId, winner.userId);

    let announced = true;
    try {
      const channel = guild.channels.cache.get(config.channel_id);
      await channel.send(buildAnnouncement({ winner, roleId: role.id, month, runnersUp: eligible.slice(1), kind }));
    } catch (err) {
      announced = false;
      log.error?.(`❌ Member of the Month: couldn't post the announcement in ${guild.name}: ${err.message}`);
    }
    return { status: "awarded", month, announced, winner: { userId: winner.userId, total: winner.total } };
  } catch (err) {
    // Not completed: give the month back so the next tick tries again.
    if (claim) await db.releaseAward(guildId, month, claim.previous).catch(() => {});
    return { status: "failed", month, error: err?.message || String(err) };
  }
}

// ─── Scheduler ───────────────────────────────────────────────────────────────

/**
 * Checks every minute. A server is due when last month hasn't been awarded yet, which
 * also means a bot that was offline at midnight on the 1st catches up on restart.
 */
export function startMotmScheduler(client, { intervalMs = 60_000, firstRunMs = 20_000, db = lazyDb, now = Date.now, log = console } = {}) {
  const retryAt = new Map(); // guildId -> earliest time to try again after a problem
  let running = false;

  async function tick() {
    if (running) return;
    running = true;
    try {
      const t = now();
      const due = prevMonthKey(t);
      const configs = await db.listEnabledMotmConfigs();
      for (const cfg of configs) {
        if (cfg.last_awarded_month === due) continue;
        if (!client.guilds.cache.has(cfg.guild_id)) continue;
        if ((retryAt.get(cfg.guild_id) ?? 0) > t) continue;

        const res = await runAward(client, cfg.guild_id, { kind: "auto", now: t, db, log });
        if (res.status === "awarded") {
          log.log?.(`🏆 Member of the Month ${res.month} awarded in ${cfg.guild_id} to ${res.winner.userId}`);
        } else if (res.status === "no_winner") {
          log.log?.(`ℹ️ Member of the Month ${res.month}: no eligible activity in ${cfg.guild_id}`);
        } else if (res.status === "misconfigured") {
          retryAt.set(cfg.guild_id, t + RETRY_AFTER_FAILURE_MS);
          log.warn?.(`⚠️ Member of the Month isn't set up correctly in ${cfg.guild_id}: ${res.problems.join(" ")}`);
        } else if (res.status === "failed") {
          retryAt.set(cfg.guild_id, t + RETRY_AFTER_FAILURE_MS);
          log.error?.(`❌ Member of the Month award failed in ${cfg.guild_id}: ${res.error}`);
        }
      }
    } catch (err) {
      log.error?.("❌ Member of the Month scheduler error:", err?.message || err);
    } finally {
      running = false;
    }
  }

  const first = setTimeout(() => { void tick(); }, firstRunMs);
  const timer = setInterval(() => { void tick(); }, intervalMs);
  first.unref?.();
  timer.unref?.();
  return { tick, stop: () => { clearTimeout(first); clearInterval(timer); } };
}

/** When the next scheduled award happens (start of next month, UTC). */
export const nextAwardMs = (now = Date.now()) => nextMonthStartMs(now);
