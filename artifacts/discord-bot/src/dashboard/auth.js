// Discord OAuth2 login for the dashboard (authorization-code flow, scopes: identify + guilds).
import {
  COOKIE_SID,
  COOKIE_STATE,
  createSession,
  destroySession,
  getSession,
  parseCookies,
  randomToken,
  safeEqual,
  serializeCookie,
} from "./session.js";

const DISCORD_API = (process.env.DISCORD_API_BASE || "https://discord.com/api/v10").replace(/\/+$/, "");
const AUTHORIZE_URL = "https://discord.com/oauth2/authorize";

export const PERM_ADMINISTRATOR = 0x8n;
export const PERM_MANAGE_GUILD = 0x20n;

/** Public origin of the site, e.g. https://nilou.example.com (no trailing slash). */
export function getOrigin(req) {
  const configured = (process.env.DASHBOARD_URL || process.env.BASE_URL || "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim()
    || (req.socket?.encrypted ? "https" : "http");
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost").split(",")[0].trim();
  return `${proto}://${host}`;
}

export const isSecureOrigin = (origin) => origin.startsWith("https://");

/** Only allow same-site relative paths after login (prevents open redirects). */
export function sanitizeNext(value) {
  const next = String(value || "");
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\") || next.length > 200) return "/dashboard";
  if (next.startsWith("/auth") || next.startsWith("/api")) return "/dashboard";
  return next;
}

export function canManageGuild(guild) {
  if (guild.owner) return true;
  let bits = 0n;
  try {
    bits = BigInt(guild.permissions ?? 0);
  } catch {
    bits = 0n;
  }
  return (bits & PERM_ADMINISTRATOR) !== 0n || (bits & PERM_MANAGE_GUILD) !== 0n;
}

export function avatarUrl(user) {
  if (user.avatar) {
    const ext = String(user.avatar).startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=128`;
  }
  let index = 0;
  try {
    index = Number((BigInt(user.id) >> 22n) % 6n);
  } catch {
    index = 0;
  }
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

export function guildIconUrl(guild) {
  if (!guild.icon) return null;
  const ext = String(guild.icon).startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.${ext}?size=128`;
}

function redirect(res, location, cookies = []) {
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.setHeader("Cache-Control", "no-store");
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
  res.end();
}

function page(res, status, title, message) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
      + `<title>${title}</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;`
      + `background:#07060f;color:#f3eefc;font-family:system-ui,sans-serif;text-align:center;padding:24px">`
      + `<div style="max-width:460px"><h1 style="color:#ff6b81;margin:0 0 12px">${title}</h1>`
      + `<p style="color:#a79fc4;line-height:1.6">${message}</p>`
      + `<p><a href="/" style="color:#52d8ff">Back to Nilou</a></p></div></body>`,
  );
}

async function discordJson(path, token) {
  const response = await fetch(`${DISCORD_API}${path}`, {
    headers: { Authorization: `Bearer ${token}`, "User-Agent": "NilouDashboard (https://github.com/raidenfx0/nilou, 1.0)" },
  });
  if (!response.ok) {
    const error = new Error(`Discord ${path} responded ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

/** Fetch every guild the user is in (Discord pages at 200). */
export async function fetchUserGuilds(token) {
  const all = [];
  let after = "";
  for (let page = 0; page < 5; page++) {
    const batch = await discordJson(`/users/@me/guilds?limit=200${after ? `&after=${after}` : ""}`, token);
    all.push(...batch);
    if (batch.length < 200) break;
    after = batch[batch.length - 1].id;
  }
  return all.map((g) => ({
    id: String(g.id),
    name: String(g.name),
    icon: g.icon || null,
    owner: Boolean(g.owner),
    permissions: String(g.permissions ?? "0"),
  }));
}

export function handleLogin(req, res, url, { clientId }) {
  const secret = process.env.DISCORD_CLIENT_SECRET;
  if (!clientId || !secret) {
    return page(
      res,
      503,
      "Login isn't set up yet",
      "The bot owner still needs to add <code>DISCORD_CLIENT_SECRET</code> to the bot's environment variables.",
    );
  }
  const origin = getOrigin(req);
  const state = randomToken(18);
  const next = sanitizeNext(url.searchParams.get("next"));
  const query = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: `${origin}/auth/callback`,
    scope: "identify guilds",
    state,
  });
  if (process.env.DISCORD_OAUTH_PROMPT === "none") query.set("prompt", "none");
  const stateCookie = serializeCookie(COOKIE_STATE, `${state}|${next}`, {
    maxAge: 600,
    secure: isSecureOrigin(origin),
  });
  return redirect(res, `${AUTHORIZE_URL}?${query}`, [stateCookie]);
}

export async function handleCallback(req, res, url, { clientId }) {
  const origin = getOrigin(req);
  const secure = isSecureOrigin(origin);
  const clearState = serializeCookie(COOKIE_STATE, "", { maxAge: 0, secure });

  if (url.searchParams.get("error")) return redirect(res, "/?login=denied", [clearState]);

  const cookies = parseCookies(req.headers.cookie);
  const [savedState = "", savedNext = "/dashboard"] = String(cookies[COOKIE_STATE] || "").split("|");
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  if (!savedState || !code || !safeEqual(savedState, state)) {
    return redirect(res, "/?login=state", [clearState]);
  }

  try {
    const tokenResponse = await fetch(`${DISCORD_API}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: process.env.DISCORD_CLIENT_SECRET || "",
        grant_type: "authorization_code",
        code,
        redirect_uri: `${origin}/auth/callback`,
      }),
    });
    if (!tokenResponse.ok) throw new Error(`token exchange failed (${tokenResponse.status})`);
    const token = await tokenResponse.json();

    const [user, guilds] = await Promise.all([
      discordJson("/users/@me", token.access_token),
      fetchUserGuilds(token.access_token),
    ]);

    const old = getSession(req);
    if (old) destroySession(old.id);

    const session = createSession({
      userId: String(user.id),
      username: String(user.username),
      globalName: user.global_name ? String(user.global_name) : null,
      avatarUrl: avatarUrl(user),
      guilds,
      guildsFetchedAt: Date.now(),
      accessToken: token.access_token,
      tokenExpiresAt: Date.now() + Number(token.expires_in || 604800) * 1000,
    });

    const sidCookie = serializeCookie(COOKIE_SID, session.id, {
      maxAge: Math.floor((session.expiresAt - Date.now()) / 1000),
      secure,
    });
    return redirect(res, sanitizeNext(savedNext), [sidCookie, clearState]);
  } catch (error) {
    console.error("Dashboard login failed:", error.message);
    return redirect(res, "/?login=failed", [clearState]);
  }
}

export function handleLogout(req, res) {
  const origin = getOrigin(req);
  const session = getSession(req);
  if (session) destroySession(session.id);
  return redirect(res, "/", [serializeCookie(COOKIE_SID, "", { maxAge: 0, secure: isSecureOrigin(origin) })]);
}
