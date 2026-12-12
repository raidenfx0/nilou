/**
 * Member of the Month: scoring and month/date helpers (pure, no I/O).
 *
 * Formula (from the "Engagement Scoring System" doc):
 *   text  = sqrt(messages) x 25        diminishing returns, so spam can't dominate
 *   voice = voice hours    x 10        steady, linear bonus
 *   total = text + voice
 *
 * All dates are UTC, so "the 1st of the month" is the same moment for everyone.
 */

export const TEXT_WEIGHT = 25;
export const VOICE_WEIGHT = 10;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Points for a number of messages and milliseconds spent in voice. */
export function scorePoints(messages, voiceMs) {
  const m = Math.max(0, Number(messages) || 0);
  const ms = Math.max(0, Number(voiceMs) || 0);
  const text = Math.sqrt(m) * TEXT_WEIGHT;
  const voice = (ms / HOUR_MS) * VOICE_WEIGHT;
  return { messages: m, voiceMs: ms, text, voice, total: text + voice };
}

const pointsFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 486.0612 -> "486.06", 1234.5 -> "1,234.50" */
export const formatPoints = (n) => pointsFormat.format(Math.round((Number(n) || 0) * 100) / 100);

/** 45_000_000 -> "12h 30m", 90_000 -> "1m", 0 -> "0m" */
export function formatDuration(ms) {
  const mins = Math.floor(Math.max(0, Number(ms) || 0) / 60_000);
  const h = Math.floor(mins / 60);
  return h > 0 ? `${h}h ${mins % 60}m` : `${mins}m`;
}

export const formatCount = (n) => new Intl.NumberFormat("en-US").format(Math.round(Number(n) || 0));

/**
 * Rank members best-first. Ties break on messages, then voice time, then user id,
 * so the result is always deterministic.
 * rows: [{ userId, messages, voiceMs }] -> same rows plus text/voice/total points.
 */
export function rankMembers(rows) {
  return rows
    .map((r) => ({ userId: String(r.userId), ...scorePoints(r.messages, r.voiceMs) }))
    .sort((a, b) =>
      b.total - a.total ||
      b.messages - a.messages ||
      b.voiceMs - a.voiceMs ||
      (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
}

// ─── UTC date helpers ────────────────────────────────────────────────────────

export const utcDay = (ts) => new Date(ts).toISOString().slice(0, 10);
export const monthKey = (ts) => new Date(ts).toISOString().slice(0, 7);
export const isMonthKey = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ""));

/** The month before the one containing `ts`, e.g. 2027-01-15 -> "2026-12". */
export function prevMonthKey(ts) {
  const d = new Date(ts);
  return monthKey(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
}

/** Start of the next month (UTC) in ms: when the next award is due. */
export function nextMonthStartMs(ts) {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

/** "2026-11" -> { start: "2026-11-01", end: "2026-12-01" } (end is exclusive). */
export function monthBounds(key) {
  if (!isMonthKey(key)) throw new RangeError(`Bad month key: ${key}`);
  const [y, m] = key.split("-").map(Number);
  return {
    start: `${key}-01`,
    end: utcDay(Date.UTC(y, m, 1)),
  };
}

/** "2026-11" -> "November 2026" */
export function monthLabel(key) {
  const [y, m] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(y, m - 1, 1)));
}

/**
 * Split [startMs, endMs) at UTC midnights so time spent across midnight (or
 * across the month boundary) lands on the correct day.
 * -> [{ day: "2026-11-30", ms: 600000 }, { day: "2026-12-01", ms: 300000 }]
 */
export function splitByUtcDay(startMs, endMs) {
  const parts = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const dayEnd = (Math.floor(cursor / DAY_MS) + 1) * DAY_MS;
    const stop = Math.min(dayEnd, endMs);
    parts.push({ day: utcDay(cursor), ms: stop - cursor });
    cursor = stop;
  }
  return parts;
}
