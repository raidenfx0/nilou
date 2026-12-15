// A quiet header picture for the bot's big cards (help, about).
//
// Drawn in code, so it needs no download, no copyright-protected art and no host
// fonts: one dark surface, soft water ripples on the right, a thin gold accent and
// the title on the left. Pictures are cached, because the same few are sent often.
import { createCanvas } from "@napi-rs/canvas";
import { AttachmentBuilder } from "discord.js";
import { ensureFonts, font } from "./fonts.js";

const BG_TOP = "#14161a";
const BG_BOTTOM = "#0b0c0f";
const TEXT = "#f4f4f5";
const MUTED = "#8e929b";
const GOLD = "#f0c987";

export const BANNER_WIDTH = 1200;
export const BANNER_HEIGHT = 380;

const cache = new Map();
const CACHE_LIMIT = 24;

/** Shrinks the font size until the text fits `maxWidth`. */
function fit(ctx, value, maxWidth, size, weight, min = 28) {
  let s = size;
  ctx.font = font(s, weight);
  while (ctx.measureText(value).width > maxWidth && s > min) {
    s -= 2;
    ctx.font = font(s, weight);
  }
  return s;
}

function ripples(ctx, w, h) {
  // Concentric flattened rings, brightest near the centre, fading outward.
  const cx = w * 0.8;
  const cy = h * 1.08;
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 11; i += 1) {
    const r = 64 + i * 56;
    const alpha = Math.max(0.03, 0.2 - i * 0.017);
    ctx.strokeStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, r * 1.45, r * 0.58, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  // One warm ring so the picture is not only grey.
  ctx.strokeStyle = "rgba(240,201,135,0.38)";
  ctx.lineWidth = 1.75;
  ctx.beginPath();
  ctx.ellipse(cx, cy, 190 * 1.45, 190 * 0.58, 0, Math.PI * 1.08, Math.PI * 1.92);
  ctx.stroke();
}

/**
 * @param {{kicker?: string, title: string, sub?: string, width?: number, height?: number}} options
 * @returns {Buffer} PNG
 */
export function renderBanner({
  kicker = "NILOU",
  title,
  sub = "",
  width = BANNER_WIDTH,
  height = BANNER_HEIGHT,
} = {}) {
  const key = JSON.stringify([kicker, title, sub, width, height]);
  if (cache.has(key)) return cache.get(key);

  ensureFonts();
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");

  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, BG_TOP);
  bg.addColorStop(1, BG_BOTTOM);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  ripples(ctx, width, height);

  // Keep the left side calm so the title reads cleanly over the rings.
  const fade = ctx.createLinearGradient(0, 0, width * 0.72, 0);
  fade.addColorStop(0, "rgba(11,12,15,0.82)");
  fade.addColorStop(1, "rgba(11,12,15,0)");
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, width, height);

  const x = 68;
  const maxText = width * 0.66;

  // Gold bar, then the small spaced-out kicker.
  ctx.fillStyle = GOLD;
  ctx.fillRect(x, 92, 56, 4);
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = GOLD;
  ctx.font = font(23, 600);
  ctx.letterSpacing = "9px";
  ctx.fillText(String(kicker).toUpperCase(), x, 140);
  ctx.letterSpacing = "0px";

  ctx.fillStyle = TEXT;
  fit(ctx, String(title), maxText, 82, 700, 40);
  ctx.fillText(String(title), x, 232);

  if (sub) {
    ctx.fillStyle = MUTED;
    fit(ctx, String(sub), maxText, 31, 500, 20);
    ctx.fillText(String(sub), x, 288);
  }

  const png = canvas.toBuffer("image/png");
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, png);
  return png;
}

/**
 * The picture as a message attachment. Reference it from a container with
 * `attachment://<name>`; `alt` is read aloud by screen readers.
 */
export function bannerFile(options, name = "nilou-banner.png") {
  const alt = [options.title, options.sub].filter(Boolean).join(". ");
  return new AttachmentBuilder(renderBanner(options), { name, description: alt || "Nilou" });
}
