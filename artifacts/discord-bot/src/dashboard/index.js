// Nilou dashboard backend: Discord login, per-server permission checks, and a
// locked-down API in front of the bot's original (unauthenticated) HTTP handler.
//
//   /auth/login, /auth/callback, /auth/logout   Discord OAuth2
//   /api/public/*                               safe aggregates for the homepage
//   /api/me                                     the signed-in user + servers they can manage
//   /api/guild/:id/*                            server dashboard (requires Manage Server in that server)
//
// Every other /api/* path is rejected, so the old open endpoints can no longer be
// called from outside the bot process.
import * as store from "../data/store.js";
import {
  avatarUrl,
  canManageGuild,
  fetchUserGuilds,
  getOrigin,
  guildIconUrl,
  handleCallback,
  handleLogin,
  handleLogout,
  PERM_ADMINISTRATOR,
  PERM_MANAGE_GUILD,
} from "./auth.js";
import { destroySession, getSession } from "./session.js";
import { createMotmApi } from "./motmApi.js";

const PERM_VIEW_CHANNEL = 0x400n;
const PERM_SEND_MESSAGES = 0x800n;

const CHANNEL_KIND = { 0: "text", 2: "voice", 4: "category", 5: "announcement", 13: "stage", 15: "forum" };
const TEXT_KINDS = new Set(["text", "announcement"]);

export const LOG_EVENTS = [
  "messageDelete", "messageUpdate", "memberJoin", "memberLeave", "banAdd", "banRemove",
  "warn", "ticket", "kick", "roleAdd", "roleRemove", "echo",
];

const MAX_BODY_BYTES = 256 * 1024;
const MAX_TRIGGERS_PER_GUILD = 100;

const snowflake = (value) => /^\d{17,20}$/.test(String(value || ""));
const text = (value, max) => String(value ?? "").slice(0, max);
const httpUrl = (value) => {
  const s = String(value ?? "").trim();
  return /^https?:\/\/[^\s]{1,2000}$/i.test(s) ? s : "";
};
const hexColor = (value, fallback = "#E84057") => (/^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value) : fallback);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const type = String(req.headers["content-type"] || "");
  if (!type.toLowerCase().includes("application/json")) throw new HttpError(415, "Send JSON (Content-Type: application/json).");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Request is too large.");
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed;
  } catch {
    throw new HttpError(400, "Invalid JSON body.");
  }
}

/** Reject cross-site writes. Browsers always send Origin (or Sec-Fetch-Site) on POST. */
function assertSameSite(req) {
  const fetchSite = req.headers["sec-fetch-site"];
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") throw new HttpError(403, "Cross-site request blocked.");
  const origin = req.headers.origin;
  if (!origin) return;
  let host = "";
  try {
    host = new URL(origin).host;
  } catch {
    throw new HttpError(403, "Bad Origin header.");
  }
  const allowed = new Set([String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim()]);
  try {
    allowed.add(new URL(getOrigin(req)).host);
  } catch {
    /* ignore */
  }
  if (!allowed.has(host)) throw new HttpError(403, "Cross-site request blocked.");
}

const buckets = new Map();
function rateLimit(userId, kind, limit) {
  const now = Date.now();
  const key = `${userId}:${kind}`;
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + 60_000 };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > limit) throw new HttpError(429, "Slow down a little, then try again.");
}
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
}, 5 * 60_000).unref?.();

export function createDashboard({ client, legacyApi, deps = {} }) {
  const accessCache = new Map(); // `${userId}:${guildId}` -> { ok, at }

  const clientId = () => process.env.DISCORD_CLIENT_ID || client.application?.id || client.user?.id || "";

  const invitePermissions = () => process.env.DASHBOARD_INVITE_PERMISSIONS || "8";
  const inviteUrl = (guildId) => {
    const query = new URLSearchParams({
      client_id: clientId(),
      scope: "bot applications.commands",
      permissions: invitePermissions(),
    });
    if (guildId) {
      query.set("guild_id", guildId);
      query.set("disable_guild_select", "true");
    }
    return `https://discord.com/oauth2/authorize?${query}`;
  };

  /** Live check against Discord, so demoted users lose access right away. */
  async function userCanManage(session, guild) {
    const key = `${session.userId}:${guild.id}`;
    const cached = accessCache.get(key);
    if (cached && Date.now() - cached.at < 15_000) return cached.ok;
    let ok = guild.ownerId === session.userId;
    if (!ok) {
      const member = await guild.members.fetch(session.userId).catch(() => null);
      ok = Boolean(member && (member.permissions.has(PERM_MANAGE_GUILD) || member.permissions.has(PERM_ADMINISTRATOR)));
    }
    accessCache.set(key, { ok, at: Date.now() });
    if (accessCache.size > 5000) accessCache.clear();
    return ok;
  }

  async function authorizeGuild(session, guildId) {
    if (!snowflake(guildId)) throw new HttpError(400, "Invalid server id.");
    const guild = client.guilds.cache.get(guildId);
    if (!guild) throw new HttpError(404, "Nilou isn't in that server yet.");
    if (!(await userCanManage(session, guild))) throw new HttpError(403, "You need the Manage Server permission there.");
    return guild;
  }

  const getChannel = (guild, id, { textOnly = false, kind } = {}) => {
    if (!snowflake(id)) return null;
    const channel = guild.channels.cache.get(String(id));
    if (!channel) return null;
    const k = CHANNEL_KIND[channel.type];
    if (textOnly && !TEXT_KINDS.has(k)) return null;
    if (kind && k !== kind) return null;
    return channel;
  };

  const requireChannel = (guild, id, label, opts) => {
    const channel = getChannel(guild, id, opts);
    if (!channel) throw new HttpError(400, `${label} must be a channel from this server.`);
    return channel;
  };

  /** The person using the dashboard must also be able to post in the channel they pick. */
  async function assertCanPost(guild, session, channel) {
    const member = await guild.members.fetch(session.userId).catch(() => null);
    const perms = member ? channel.permissionsFor?.(member) : null;
    if (guild.ownerId === session.userId) return;
    if (!perms || !perms.has(PERM_VIEW_CHANNEL) || !perms.has(PERM_SEND_MESSAGES)) {
      throw new HttpError(403, "You can't send messages in that channel, so Nilou won't either.");
    }
  }

  /* ───────────────────────────── data builders ───────────────────────────── */

  const listChannels = (guild) =>
    [...guild.channels.cache.values()]
      .filter((c) => CHANNEL_KIND[c.type])
      .map((c) => ({
        id: c.id,
        name: c.name,
        kind: CHANNEL_KIND[c.type],
        parentId: c.parentId || null,
        position: c.rawPosition ?? c.position ?? 0,
      }))
      .sort((a, b) => a.position - b.position);

  const listRoles = (guild) =>
    [...guild.roles.cache.values()]
      .filter((r) => r.id !== guild.id)
      .map((r) => ({ id: r.id, name: r.name, color: r.hexColor || "#99aab5", managed: Boolean(r.managed), position: r.position }))
      .sort((a, b) => b.position - a.position);

  function guildSummary(guild) {
    return {
      id: guild.id,
      name: guild.name,
      iconUrl: guild.iconURL?.({ extension: "png", size: 256 }) || null,
      bannerUrl: guild.bannerURL?.({ extension: "png", size: 1024 }) || null,
      memberCount: guild.memberCount,
      ownerId: guild.ownerId,
      boostTier: guild.premiumTier ?? 0,
      boostCount: guild.premiumSubscriptionCount ?? 0,
      channels: listChannels(guild),
      roles: listRoles(guild),
    };
  }

  function guildConfig(guild) {
    const gid = guild.id;
    const prefix = `${gid}:`;
    const stickies = [];
    for (const [key, data] of store.stickyMessages) {
      if (!key.startsWith(prefix)) continue;
      stickies.push({ channelId: key.slice(prefix.length), title: data.title ?? null, content: data.content ?? "", color: data.color });
    }
    const boards = [];
    for (const [key, cfg] of store.starboards) if (key.startsWith(prefix)) boards.push(cfg);
    const cd = store.countdowns.get(gid);
    const logging = store.loggingConfig.get(gid) || { enabled: false, channelId: null, events: [...LOG_EVENTS] };

    return {
      welcome: store.welcomeChannels.get(gid) || null,
      logging: { enabled: Boolean(logging.enabled), channelId: logging.channelId || null, events: logging.events?.length ? logging.events : [...LOG_EVENTS] },
      logEvents: LOG_EVENTS,
      triggers: store.triggers.get(gid) || [],
      support: {
        ticket: deps.getTicketDashboardConfig?.(gid) ?? null,
        modmail: deps.getModmailDashboardConfig?.(gid) ?? null,
        boost: store.boosterConfigs.get(gid) || null,
        twitchSubscriber: store.twitchSubscriberConfigs.get(gid) || null,
      },
      countdown: cd ? { ...cd, pinned: store.pinnedCountdowns.get(gid) || null } : null,
      counting: store.countingChannels.get(gid) || null,
      starboards: boards,
      stickies,
      giveaways: [...store.giveaways.values()]
        .filter((g) => g.guildId === gid)
        .map((g) => ({ messageId: g.messageId, channelId: g.channelId, prize: g.prize, winnerCount: g.winnerCount, endTime: g.endTime, ended: Boolean(g.ended) })),
      tickets: [...store.tickets.values()]
        .filter((t) => t.guildId === gid)
        .sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0))
        .slice(0, 50)
        .map((t) => ({ id: t.id, channelId: t.channelId, userId: t.userId, type: t.type, reason: t.reason, open: Boolean(t.open), openedAt: t.openedAt })),
      modmailTicketCount: [...store.modmailTickets.values()].filter((t) => t.guildId === gid).length,
      afkCount: [...store.afkUsers.keys()].filter((k) => k.startsWith(prefix)).length,
      adminRoleId: store.adminRoles.get(gid) || null,
    };
  }

  async function resolveNames(guild, ids) {
    const names = {};
    for (const id of ids.slice(0, 60)) {
      const cached = guild.members.cache.get(id)?.user || client.users.cache.get(id);
      if (cached) {
        names[id] = { name: cached.globalName || cached.username, avatarUrl: cached.displayAvatarURL?.({ extension: "png", size: 64 }) || null };
        continue;
      }
      const user = await client.users.fetch(id).catch(() => null);
      if (user) names[id] = { name: user.globalName || user.username, avatarUrl: user.displayAvatarURL?.({ extension: "png", size: 64 }) || null };
    }
    return names;
  }

  /* ───────────────────────── legacy delegation ───────────────────────── */

  /** Run one of the bot's original handlers with the (already authorised) guild id forced into the body. */
  function runLegacy(req, res, legacyPath, body) {
    req.url = legacyPath;
    req.method = "POST";
    req.body = body;
    return legacyApi(req, res);
  }

  function sanitizeEmbed(embed = {}) {
    return {
      title: text(embed.title, 256),
      description: text(embed.description, 4000),
      color: hexColor(embed.color),
      footer: text(embed.footer, 2048),
      imageUrl: httpUrl(embed.imageUrl),
      thumbnailUrl: httpUrl(embed.thumbnailUrl),
    };
  }

  function validateSupport(guild, body) {
    const t = body.ticket;
    if (t) {
      for (const option of Array.isArray(t.panelOptions) ? t.panelOptions : []) {
        if (option.categoryId && !getChannel(guild, option.categoryId, { kind: "category" })) {
          throw new HttpError(400, `Ticket option "${text(option.label, 40)}" points to a category that isn't in this server.`);
        }
      }
      for (const key of ["panelEmbed", "openedEmbed", "openedLogEmbed", "closedEmbed"]) if (t[key]) t[key] = sanitizeEmbed(t[key]);
    }
    const m = body.modmail;
    if (m) {
      if (m.categoryId && !getChannel(guild, m.categoryId, { kind: "category" })) throw new HttpError(400, "ModMail category must be a category from this server.");
      if (m.logChannelId) requireChannel(guild, m.logChannelId, "ModMail log channel", { textOnly: true });
      if (m.staffRoleId && !guild.roles.cache.has(String(m.staffRoleId))) throw new HttpError(400, "ModMail staff role must be a role from this server.");
      if (m.embeds && typeof m.embeds === "object") for (const key of Object.keys(m.embeds)) m.embeds[key] = sanitizeEmbed(m.embeds[key]);
    }
    for (const key of ["boost", "twitchSubscriber"]) {
      const c = body[key];
      if (!c) continue;
      if (c.channelId) requireChannel(guild, c.channelId, "Thank-you channel", { textOnly: true });
      if (c.roleId && !guild.roles.cache.has(String(c.roleId))) throw new HttpError(400, "Subscriber role must be a role from this server.");
      if (c.embed) c.embed = sanitizeEmbed(c.embed);
      c.content = text(c.content, 2000);
    }
  }

  /* ───────────────────────────── route handlers ───────────────────────────── */

  const motmApi = createMotmApi({
    client, HttpError, snowflake, requireChannel, assertCanPost, db: deps.motm,
  });

  async function handleGuildRoute(req, res, session, guildId, rest, url) {
    const guild = await authorizeGuild(session, guildId);
    const isWrite = req.method === "POST";

    if (!isWrite) {
      if (rest === "") return send(res, 200, guildSummary(guild));
      if (rest === "/config") return send(res, 200, guildConfig(guild));

      if (rest === "/warnings") {
        const rows = (await deps.getAllWarnings?.(guild.id)) || [];
        const ids = [...new Set(rows.flatMap((w) => [w.user_id, w.moderator_id]))].filter(Boolean);
        return send(res, 200, { warnings: rows.slice(0, 200), users: await resolveNames(guild, ids) });
      }

      if (rest === "/events") {
        const events = await guild.scheduledEvents.fetch().catch(() => null);
        return send(res, 200, {
          events: events
            ? [...events.values()].map((e) => ({
              id: e.id,
              name: e.name,
              description: e.description ?? "",
              startTime: e.scheduledStartAt?.toISOString() ?? null,
              endTime: e.scheduledEndAt?.toISOString() ?? null,
              status: e.status,
              url: `https://discord.com/events/${guild.id}/${e.id}`,
            }))
            : [],
        });
      }
      if (rest.startsWith("/motm")) {
        const body = await motmApi.get(guild, rest, url);
        if (body) return send(res, 200, body);
      }
      throw new HttpError(404, "Not found");
    }

    // ── writes ──
    assertSameSite(req);
    rateLimit(session.userId, "write", 60);
    const body = await readJson(req);

    switch (rest) {
      case "/motm/config":
        return send(res, 200, await motmApi.saveConfig(guild, session, body));

      case "/welcome": {
        requireChannel(guild, body.channelId, "Welcome channel", { textOnly: true });
        const thumbnail = body.thumbnail === "avatar" || body.thumbnail === "none" ? body.thumbnail : (httpUrl(body.thumbnail) || "avatar");
        return runLegacy(req, res, "/api/welcome/update", {
          guildId: guild.id,
          channelId: String(body.channelId),
          title: text(body.title, 256),
          message: text(body.message, 2000),
          color: hexColor(body.color),
          thumbnail,
          image: httpUrl(body.image),
          showFields: body.showFields !== false,
        });
      }

      case "/logging": {
        const events = Array.isArray(body.events) ? body.events.filter((e) => LOG_EVENTS.includes(e)) : undefined;
        let channelId = body.channelId ?? undefined;
        if (channelId) requireChannel(guild, channelId, "Log channel", { textOnly: true });
        else if (channelId === "") channelId = null;
        return runLegacy(req, res, "/api/logging/update", { guildId: guild.id, enabled: Boolean(body.enabled), channelId, events });
      }

      case "/triggers/add": {
        const phrase = text(body.phrase, 100).trim();
        const response = text(body.response, 2000).trim();
        if (!phrase || !response) throw new HttpError(400, "Add both a phrase and a response.");
        const list = store.triggers.get(guild.id) || [];
        if (list.length >= MAX_TRIGGERS_PER_GUILD && !list.some((t) => t.phrase === phrase.toLowerCase())) {
          throw new HttpError(400, `You can have up to ${MAX_TRIGGERS_PER_GUILD} auto-responses per server.`);
        }
        return runLegacy(req, res, "/api/trigger/add", { guildId: guild.id, phrase, response, exact: Boolean(body.exact) });
      }

      case "/triggers/remove": {
        const phrase = text(body.phrase, 100).trim();
        if (!phrase) throw new HttpError(400, "Which phrase?");
        return runLegacy(req, res, "/api/trigger/remove", { guildId: guild.id, phrase });
      }

      case "/support/config": {
        validateSupport(guild, body);
        return runLegacy(req, res, "/api/support/config", { ...body, guildId: guild.id });
      }

      case "/support/panel": {
        const channel = requireChannel(guild, body.channelId, "Panel channel", { textOnly: true });
        await assertCanPost(guild, session, channel);
        return runLegacy(req, res, "/api/support/panel", { guildId: guild.id, channelId: channel.id });
      }

      case "/embed": {
        const channel = requireChannel(guild, body.channelId, "Channel", { textOnly: true });
        await assertCanPost(guild, session, channel);
        const embed = sanitizeEmbed({ ...body, imageUrl: body.image, thumbnailUrl: body.thumbnail });
        if (!embed.title.trim() || !embed.description.trim()) throw new HttpError(400, "An embed needs a title and a description.");
        return runLegacy(req, res, "/api/send-embed", {
          guildId: guild.id,
          channelId: channel.id,
          title: embed.title,
          description: embed.description,
          color: embed.color,
          footer: embed.footer,
          image: embed.imageUrl || undefined,
          thumbnail: embed.thumbnailUrl || undefined,
        });
      }

      case "/countdown/post": {
        const channel = requireChannel(guild, body.channelId, "Channel", { textOnly: true });
        await assertCanPost(guild, session, channel);
        return runLegacy(req, res, "/api/post-countdown", { guildId: guild.id, channelId: channel.id });
      }

      case "/warnings/remove": {
        const id = Number(body.id);
        const rows = (await deps.getAllWarnings?.(guild.id)) || [];
        if (!Number.isInteger(id) || !rows.some((w) => Number(w.id) === id)) throw new HttpError(404, "That warning isn't in this server.");
        await deps.removeWarning?.(id);
        return send(res, 200, { success: true });
      }

      default:
        throw new HttpError(404, "Not found");
    }
  }

  async function handleMe(req, res, session, url) {
    if (url.searchParams.get("refresh") === "1" && Date.now() - session.guildsFetchedAt > 10_000) {
      try {
        session.guilds = await fetchUserGuilds(session.accessToken);
        session.guildsFetchedAt = Date.now();
      } catch (error) {
        if (error.status === 401) {
          destroySession(session.id);
          throw new HttpError(401, "Your Discord login expired. Please sign in again.");
        }
      }
    }
    const guilds = session.guilds
      .filter(canManageGuild)
      .map((g) => ({
        id: g.id,
        name: g.name,
        iconUrl: guildIconUrl(g),
        owner: g.owner,
        botPresent: client.guilds.cache.has(g.id),
        inviteUrl: inviteUrl(g.id),
      }))
      .sort((a, b) => Number(b.botPresent) - Number(a.botPresent) || a.name.localeCompare(b.name));
    return send(res, 200, {
      user: { id: session.userId, username: session.username, globalName: session.globalName, avatarUrl: session.avatarUrl },
      guilds,
      botReady: client.isReady(),
    });
  }

  function publicStats() {
    const guilds = [...client.guilds.cache.values()];
    return {
      status: client.isReady() ? "online" : "offline",
      guilds: guilds.length,
      members: guilds.reduce((sum, g) => sum + (g.memberCount || 0), 0),
      commands: client.commands?.size ?? 0,
      ping: Math.max(0, Math.round(client.ws?.ping ?? 0)),
      uptimeMs: Math.max(0, Date.now() - (store.botStats.startTime || Date.now())),
    };
  }

  function publicBot(req) {
    return {
      id: clientId(),
      name: client.user?.username || "Nilou",
      avatarUrl: client.user?.displayAvatarURL?.({ extension: "png", size: 512 }) || null,
      inviteUrl: clientId() ? inviteUrl() : null,
      heroImage: process.env.DASHBOARD_HERO_IMAGE || "https://enka.network/ui/UI_Gacha_AvatarImg_Nilou.png",
      loginReady: Boolean(clientId() && process.env.DISCORD_CLIENT_SECRET),
      origin: getOrigin(req),
    };
  }

  async function handlePublicEvents(req, res, guildId) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    if (!snowflake(guildId)) return send(res, 404, { error: "Server not found" });
    const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch?.(guildId).catch(() => null);
    if (!guild) return send(res, 404, { error: "Server not found" });
    try {
      const scheduledEvents = await guild.scheduledEvents.fetch();
      return send(res, 200, [...scheduledEvents.values()].map((event) => ({
        id: event.id,
        name: event.name,
        description: event.description ?? "",
        startTime: event.scheduledStartAt?.toISOString() ?? null,
        endTime: event.scheduledEndAt?.toISOString() ?? null,
        status: event.status,
        url: `https://discord.com/events/${guild.id}/${event.id}`,
      })));
    } catch (error) {
      console.error("Could not fetch Discord events:", error);
      return send(res, 500, { error: "Could not fetch Discord events" });
    }
  }

  async function dispatch(req, res, url, pathname, isAuth) {
    if (!client.isReady()) throw new HttpError(503, "Nilou is waking up. Try again in a few seconds.");

    if (isAuth) {
      if (req.method !== "GET") throw new HttpError(405, "Use GET.");
      if (pathname === "/auth/login") return handleLogin(req, res, url, { clientId: clientId() });
      if (pathname === "/auth/callback") return handleCallback(req, res, url, { clientId: clientId() });
      if (pathname === "/auth/logout") return handleLogout(req, res);
      throw new HttpError(404, "Not found");
    }

    if (req.method === "OPTIONS") {
      if (pathname.startsWith("/api/events/")) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      }
      res.statusCode = 204;
      res.end();
      return undefined;
    }

    if (pathname === "/api/public/stats" && req.method === "GET") return send(res, 200, publicStats());
    if (pathname === "/api/public/bot" && req.method === "GET") return send(res, 200, publicBot(req));

    const eventsMatch = pathname.match(/^\/api\/events\/([^/]+)$/);
    if (eventsMatch && req.method === "GET") return handlePublicEvents(req, res, eventsMatch[1]);

    const session = getSession(req);
    if (!session) throw new HttpError(401, "Sign in with Discord first.");
    if (req.method === "GET") rateLimit(session.userId, "read", 300);

    if (pathname === "/api/me" && req.method === "GET") return handleMe(req, res, session, url);

    const match = pathname.match(/^\/api\/guild\/(\d{17,20})(\/.*)?$/);
    if (match) return handleGuildRoute(req, res, session, match[1], match[2] || "", url);

    throw new HttpError(404, "Not found");
  }

  /** Resolves to true when it handled the request (everything under /api and /auth). */
  return async function handle(req, res) {
    const raw = req.url || "/";
    const normalized = raw.startsWith("/bot-api") ? raw.replace(/^\/bot-api/, "/api") : raw;
    const isApi = normalized === "/api" || normalized.startsWith("/api/") || normalized.startsWith("/api?");
    const isAuth = normalized.startsWith("/auth/");
    if (!isApi && !isAuth) return false;

    req.url = normalized;
    const url = new URL(normalized, "http://localhost");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    try {
      await dispatch(req, res, url, pathname, isAuth);
    } catch (error) {
      if (!res.headersSent) {
        if (error instanceof HttpError) {
          send(res, error.status, { error: error.message });
        } else {
          console.error("Dashboard API error:", error);
          send(res, 500, { error: "Something went wrong on Nilou's side." });
        }
      }
    }
    return true;
  };
}

/** Headers applied to the static site. */
export function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https:",
      "connect-src 'self'",
      "frame-src 'none'",
      "worker-src 'self' blob:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self' https://discord.com",
    ].join("; "),
  );
  next();
}
