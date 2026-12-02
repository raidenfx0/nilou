// In-memory dashboard sessions + tiny cookie helpers (no extra dependencies).
//
// Sessions live in memory on purpose: they hold the user's Discord OAuth access
// token, which should never be written to disk or to the database. The cost is
// that everyone has to log in again after the bot restarts.
import crypto from "node:crypto";

export const COOKIE_SID = "nilou_sid";
export const COOKIE_STATE = "nilou_state";

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;

const sessions = new Map();

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ""));
  const right = Buffer.from(String(b ?? ""));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function parseCookies(header = "") {
  const out = {};
  for (const part of String(header).split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      out[name] = decodeURIComponent(raw);
    } catch {
      out[name] = raw;
    }
  }
  return out;
}

export function serializeCookie(name, value, { maxAge, secure = false, httpOnly = true, sameSite = "Lax", path = "/" } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (httpOnly) parts.push("HttpOnly");
  if (secure) parts.push("Secure");
  if (maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(maxAge))}`);
  return parts.join("; ");
}

export function createSession(data) {
  if (sessions.size >= MAX_SESSIONS) {
    // Drop the oldest sessions so a flood of logins can't exhaust memory.
    const oldest = [...sessions.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen).slice(0, 500);
    for (const [id] of oldest) sessions.delete(id);
  }
  const id = randomToken(32);
  const now = Date.now();
  const session = {
    ...data,
    id,
    createdAt: now,
    lastSeen: now,
    expiresAt: Math.min(now + SESSION_TTL_MS, data.tokenExpiresAt || now + SESSION_TTL_MS),
  };
  sessions.set(id, session);
  return session;
}

export function getSession(req) {
  const id = parseCookies(req.headers.cookie)[COOKIE_SID];
  if (!id) return null;
  const session = sessions.get(id);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(id);
    return null;
  }
  session.lastSeen = Date.now();
  return session;
}

export function destroySession(id) {
  if (id) sessions.delete(id);
}

export function sessionCount() {
  return sessions.size;
}

const sweep = setInterval(() => {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(id);
  }
}, 10 * 60 * 1000);
sweep.unref?.();
