/**
 * Draws the live Dance Battle card: a pixel-art stage with both dancers, HP bars, worn items,
 * the last round's result, and the victory screen. Pure drawing: pass it a "view" and get a PNG.
 */
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { fileURLToPath } from "node:url";
import { composeDancer, getIcon, COMPOSITE } from "./sprites.js";
import { ITEMS, RARITY, SLOTS } from "../items.js";
import { MOVE_INFO } from "./engine.js";

export const CARD_W = 960;
export const CARD_H = 456;
const LOW = 4;                                   // the stage is drawn at 1/4 size, then scaled up
const FONT = "PressStart";
const FALLBACK = `"DejaVu Sans", "Noto Sans", sans-serif`;
const FEET_Y = 388;
const CENTERS = { a: 250, b: 710 };

let fontReady = false;
function ensureFont() {
  if (fontReady) return;
  try { GlobalFonts.registerFromPath(fileURLToPath(new URL("../../../assets/fonts/PressStart2P-Regular.woff2", import.meta.url)), FONT); } catch { /* falls back to a system font */ }
  fontReady = true;
}

// Small deterministic random generator so a battle's sparkles don't flicker between rounds.
function rng(seed) {
  let s = [...String(seed)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7) || 1;
  return () => { s = (s * 1664525 + 1013904223) | 0; return ((s >>> 0) % 100000) / 100000; };
}
const lerp = (a, b, t) => Math.round(a + (b - a) * t);
const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (c1, c2, t) => { const [a, b] = [hexToRgb(c1), hexToRgb(c2)]; return `rgb(${lerp(a[0], b[0], t)},${lerp(a[1], b[1], t)},${lerp(a[2], b[2], t)})`; };

function text(ctx, str, x, y, { size = 12, color = "#fff", align = "left", outline = "#0d0010", weight = 1 } = {}) {
  ctx.font = `${size}px ${FONT}, ${FALLBACK}`;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(3, Math.round(size / 3)) * weight;
  ctx.strokeStyle = outline;
  ctx.strokeText(str, x, y);
  ctx.fillStyle = color;
  ctx.fillText(str, x, y);
}
function fit(ctx, str, maxWidth, size) {
  ctx.font = `${size}px ${FONT}, ${FALLBACK}`;
  let s = String(str);
  while (s.length > 1 && ctx.measureText(s).width > maxWidth) s = s.slice(0, -1);
  return s.length < String(str).length ? `${s.trimEnd()}…` : s;
}

// ─── the stage ───────────────────────────────────────────────────────────────

function drawStage(seed, { height = CARD_H, feetY = FEET_Y } = {}) {
  const w = CARD_W / LOW, h = height / LOW;                                  // 240 x 114
  const c = createCanvas(w, h);
  const g = c.getContext("2d");
  const rand = rng(seed);

  for (let y = 0; y < 78; y++) { g.fillStyle = mix("#0d0010", "#2a0a2e", y / 78); g.fillRect(0, y, w, 1); }
  for (let i = 0; i < 46; i++) {                                              // distant sparkles
    g.fillStyle = rand() > 0.5 ? "#6b4a86" : "#a98bc4";
    g.fillRect(Math.floor(30 + rand() * (w - 60)), Math.floor(12 + rand() * 54), 1, 1);
  }
  g.fillStyle = "#1a0b24";                                                    // wall panels
  for (let x = 30; x < w - 30; x += 30) g.fillRect(x, 12, 1, 66);

  const floorTop = 78;                                                        // floor
  g.fillStyle = "#3b1f2b"; g.fillRect(0, floorTop, w, h - floorTop);
  g.fillStyle = "#f2c94c"; g.fillRect(0, floorTop, w, 1);
  g.fillStyle = "#6b3a4a"; g.fillRect(0, floorTop + 1, w, 1);
  for (let y = floorTop + 6; y < h; y += 6) { g.fillStyle = "#2a1420"; g.fillRect(0, y, w, 1); }
  for (let row = 0, y = floorTop + 2; y < h; row++, y += 6) {
    for (let x = (row % 2) * 14; x < w; x += 28) { g.fillStyle = "#2a1420"; g.fillRect(x, y, 1, 4); }
  }
  const poolY = Math.round(feetY / LOW) + 0;                                  // where the dancers stand
  for (const cx of [CENTERS.a / LOW, CENTERS.b / LOW]) {                      // light pools under the dancers
    g.fillStyle = "#5a2f3f";
    for (let dy = -4; dy <= 4; dy++) {
      const half = Math.round(32 * Math.sqrt(1 - (dy / 5) * (dy / 5)));
      g.fillRect(Math.round(cx - half), poolY + dy, half * 2, 1);
    }
    g.fillStyle = "#7a4256"; g.fillRect(Math.round(cx - 18), poolY - 1, 36, 2);
  }

  for (const side of [0, 1]) {                                                // curtains
    const x0 = side ? w - 26 : 0;
    for (let x = 0; x < 26; x++) {
      const fold = Math.floor((x + (side ? 2 : 0)) / 4) % 2;
      g.fillStyle = fold ? "#a8243a" : "#7a1630";
      g.fillRect(x0 + x, 0, 1, floorTop + 1);
    }
    g.fillStyle = "#5a0f22"; g.fillRect(side ? w - 26 : 25, 0, 1, floorTop + 1);
  }
  g.fillStyle = "#7a1630"; g.fillRect(0, 0, w, 9);                            // valance
  g.fillStyle = "#a8243a"; for (let x = 0; x < w; x += 8) g.fillRect(x, 0, 4, 9);
  g.fillStyle = "#f2c94c"; g.fillRect(0, 9, w, 1);
  for (let x = 2; x < w; x += 6) { g.fillStyle = "#b8860b"; g.fillRect(x, 10, 2, 2); }
  return c;
}

const hpColor = (pct) => (pct > 0.5 ? "#2ecc71" : pct > 0.25 ? "#f39c12" : "#e74c3c");

function drawHpBar(ctx, x, y, w, h, hp, maxHp, mirror) {
  ctx.fillStyle = "#150a1c"; ctx.fillRect(x - 3, y - 3, w + 6, h + 6);
  ctx.fillStyle = "#f2c94c"; ctx.fillRect(x - 3, y - 3, w + 6, 2); ctx.fillRect(x - 3, y + h + 1, w + 6, 2);
  const seg = 10, gap = 2, n = Math.floor((w + gap) / (seg + gap));
  const lit = Math.ceil((Math.max(0, hp) / maxHp) * n);
  for (let i = 0; i < n; i++) {
    const idx = mirror ? n - 1 - i : i;
    ctx.fillStyle = idx < lit ? hpColor(hp / maxHp) : "#2a1a33";
    ctx.fillRect(x + i * (seg + gap), y, seg, h);
    if (idx < lit) { ctx.fillStyle = "rgba(255,255,255,0.25)"; ctx.fillRect(x + i * (seg + gap), y, seg, 3); }
  }
  text(ctx, `${Math.max(0, hp)}/${maxHp}`, x + w / 2, y + h / 2 + 1, { size: 9, align: "center" });
}

function topRarityColor(equipment = {}) {
  let best = null;
  for (const slot of SLOTS) { const it = ITEMS[equipment[slot]]; if (it && (!best || RARITY[it.rarity].order > RARITY[best].order)) best = it.rarity; }
  return best ? RARITY[best].hex : "#4a90d9";
}

async function drawSlots(ctx, x, y, equipment, mirror) {
  for (let i = 0; i < SLOTS.length; i++) {
    const sx = mirror ? x - 34 - i * 40 : x + i * 40;
    const item = ITEMS[equipment?.[SLOTS[i]]];
    ctx.fillStyle = "#150a1c"; ctx.fillRect(sx, y, 34, 34);
    ctx.strokeStyle = item ? RARITY[item.rarity].hex : "#3a2a48";
    ctx.lineWidth = 2; ctx.strokeRect(sx + 1, y + 1, 32, 32);
    if (item) {
      const icon = await getIcon(item.id);
      if (icon) { ctx.imageSmoothingEnabled = false; ctx.drawImage(icon, sx + 5, y + 5, 24, 24); }
    }
  }
}

async function drawDancer(ctx, side, f, { loser = false, feetY = FEET_Y } = {}) {
  const cx = CENTERS[side];
  const mirror = side === "b";
  const scale = LOW;
  const sprite = await composeDancer(f.equipment);

  // Rarity glow + a soft spotlight cone behind the dancer.
  const glow = topRarityColor(f.equipment);
  const rg = ctx.createRadialGradient(cx, feetY - 82, 10, cx, feetY - 82, 170);
  rg.addColorStop(0, `${glow}66`); rg.addColorStop(1, `${glow}00`);
  ctx.fillStyle = rg; ctx.fillRect(cx - 190, feetY - 262, 380, 290);
  ctx.fillStyle = "rgba(255,255,255,0.05)";
  ctx.beginPath(); ctx.moveTo(cx - 22, 0); ctx.lineTo(cx + 22, 0); ctx.lineTo(cx + 120, feetY); ctx.lineTo(cx - 120, feetY); ctx.closePath(); ctx.fill();

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  if (loser) ctx.globalAlpha = 0.55;
  const dw = COMPOSITE.w * scale, dh = COMPOSITE.h * scale;
  const dx = cx - dw / 2, dy = feetY - 192;
  if (mirror) { ctx.translate(cx, 0); ctx.scale(-1, 1); ctx.translate(-cx, 0); }
  ctx.drawImage(sprite, dx, dy, dw, dh);
  ctx.restore();
}

function panel(ctx, side, f) {
  const mirror = side === "b";
  const x0 = mirror ? 550 : 20;
  const edge = mirror ? 940 : 20;                      // outer edge the text is anchored to
  const align = mirror ? "right" : "left";
  const barX = mirror ? 940 - 374 : 28;

  ctx.fillStyle = "rgba(13,0,16,0.78)"; ctx.fillRect(x0, 12, 390, 146);
  ctx.strokeStyle = "#f2c94c55"; ctx.lineWidth = 2; ctx.strokeRect(x0 + 1, 13, 388, 144);

  text(ctx, fit(ctx, f.name, 250, 14).toUpperCase(), mirror ? 932 : 28, 34, { size: 14, align });
  text(ctx, `LV ${f.level} · ${(f.rank ?? "").toUpperCase()}`, mirror ? 932 : 28, 58, { size: 9, color: "#f2c94c", align });
  if (f.rating != null) text(ctx, `${f.rating}`, mirror ? 560 + 8 : 402, 34, { size: 10, color: "#9aa3ad", align: mirror ? "left" : "right" });
  drawHpBar(ctx, barX, 76, 374, 22, f.hp, f.maxHp, mirror);
  void edge;
  return { slotX: mirror ? 932 : 28 };
}

function floatingNumbers(ctx, side, f, hit, label) {
  const cx = CENTERS[side];
  let y = 200;
  const bump = () => { const v = y; y += 26; return v; };
  if (hit.crit) text(ctx, "CRITICAL!", cx, bump(), { size: 12, color: "#f1c40f", align: "center" });
  if (hit.dodged) text(ctx, "SIDESTEP!", cx, bump(), { size: 14, color: "#6fe0f0", align: "center" });
  else if (hit.damage > 0) text(ctx, `-${hit.damage}`, cx, bump(), { size: 20, color: "#ff5a6e", align: "center" });
  if (hit.heal > 0) text(ctx, `+${hit.heal}`, cx, bump(), { size: 14, color: "#2ecc71", align: "center" });
  void label;
}

/**
 * view = {
 *   a, b: { name, level, rank, rating, hp, maxHp, combo, equipment },
 *   round, rounds, seed,
 *   last: null | { moves: {a, b}, result },        // the round just played (engine.resolveRound)
 *   end: null | { winner: "a"|"b"|"draw", reason, lineA, lineB },
 * }
 */
export async function renderBattleCard(view) {
  ensureFont();
  const canvas = createCanvas(CARD_W, CARD_H);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;

  ctx.drawImage(drawStage(view.seed ?? "nilou", { height: CARD_H, feetY: FEET_Y }), 0, 0, CARD_W, CARD_H);
  ctx.imageSmoothingEnabled = false;

  const end = view.end;
  await drawDancer(ctx, "a", view.a, { loser: end && end.winner === "b" });
  await drawDancer(ctx, "b", view.b, { loser: end && end.winner === "a" });

  panel(ctx, "a", view.a);
  panel(ctx, "b", view.b);
  await drawSlots(ctx, 28, 112, view.a.equipment, false);
  await drawSlots(ctx, 932, 112, view.b.equipment, true);
  for (const [side, f] of [["a", view.a], ["b", view.b]]) {
    if (f.combo > 0) text(ctx, `COMBO x${f.combo}`, side === "a" ? 402 : 558, 130, { size: 10, color: "#f2c94c", align: side === "a" ? "right" : "left" });
  }

  // Centre column: round counter
  text(ctx, "ROUND", 480, 38, { size: 9, color: "#9aa3ad", align: "center" });
  text(ctx, `${Math.min(view.round, view.rounds)}/${view.rounds}`, 480, 68, { size: 22, align: "center" });
  text(ctx, end ? "FINAL" : "VS", 480, 108, { size: 12, color: "#e84057", align: "center" });

  // Last round's numbers over each dancer
  if (view.last && !end) {
    const r = view.last.result;
    floatingNumbers(ctx, "a", view.a, r.a);
    floatingNumbers(ctx, "b", view.b, r.b);
  }

  // Bottom banner
  let banner = "PICK YOUR MOVE!";
  let bannerColor = "#fff";
  if (end) {
    banner = end.winner === "draw" ? "IT'S A DRAW" : `${(end.winner === "a" ? view.a.name : view.b.name).toUpperCase()} WINS!`;
    bannerColor = "#f1c40f";
  } else if (view.last) {
    const { moves, result } = view.last;
    const label = (m) => (m ? MOVE_INFO[m].label.toUpperCase() : "NO ANSWER");
    if (result.outcome === "clash") banner = `CLASH! BOTH DANCED ${label(moves.a)}`;
    else if (result.outcome === "froze") banner = "BOTH FROZE!";
    else {
      const w = result.outcome, l = w === "a" ? "b" : "a";
      banner = `${label(moves[w])} BEATS ${label(moves[l])}`;
    }
    bannerColor = "#fff";
  }
  const bw = 620, bx = (CARD_W - bw) / 2;
  ctx.fillStyle = "rgba(13,0,16,0.85)"; ctx.fillRect(bx, 408, bw, 36);
  ctx.strokeStyle = end ? "#f1c40f" : "#e8405788"; ctx.lineWidth = 2; ctx.strokeRect(bx + 1, 409, bw - 2, 34);
  text(ctx, fit(ctx, banner, bw - 24, 13), CARD_W / 2, 427, { size: 13, color: bannerColor, align: "center" });

  // Victory / defeat overlay
  if (end) {
    for (const side of ["a", "b"]) {
      const won = end.winner === side, drew = end.winner === "draw";
      const label = drew ? "DRAW" : won ? "VICTORY!" : "DEFEAT";
      const color = drew ? "#9aa3ad" : won ? "#f1c40f" : "#e74c3c";
      text(ctx, label, CENTERS[side], 178, { size: won ? 24 : 18, color, align: "center", weight: 1.3 });
      const line = side === "a" ? end.lineA : end.lineB;
      if (line) text(ctx, line, CENTERS[side], 202, { size: 10, color: "#fff", align: "center" });
    }
  }
  return canvas.toBuffer("image/png");
}


// ─── loadout card (/loadout) ─────────────────────────────────────────────────

function wrap(ctx, str, maxWidth, size, maxLines = 2) {
  ctx.font = `${size}px ${FONT}, ${FALLBACK}`;
  const words = String(str).split(" ");
  const lines = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > maxWidth && cur) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines.slice(0, maxLines);
}

const SLOT_NAME = { head: "HEADPIECE", outfit: "OUTFIT", accessory: "ACCESSORY", prop: "PROP" };

/**
 * view = { name, level, rank, equipment, derived: { hp, damagePct, sidestepPct, critPct },
 *          perks: [{ name, text }] , rating? }
 */
export async function renderLoadoutCard(view) {
  ensureFont();
  const H = 592, feetY = 456;
  const canvas = createCanvas(CARD_W, H);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(drawStage(`loadout-${view.name}`, { height: H, feetY }), 0, 0, CARD_W, H);
  ctx.imageSmoothingEnabled = false;
  await drawDancer(ctx, "a", { equipment: view.equipment }, { feetY });

  const x0 = 500, w = 440;
  ctx.fillStyle = "rgba(13,0,16,0.82)"; ctx.fillRect(x0, 14, w, H - 28);
  ctx.strokeStyle = "#f2c94c55"; ctx.lineWidth = 2; ctx.strokeRect(x0 + 1, 15, w - 2, H - 30);

  text(ctx, fit(ctx, view.name.toUpperCase(), w - 40, 14), x0 + 20, 40, { size: 14 });
  text(ctx, `LV ${view.level} · ${(view.rank ?? "").toUpperCase()}${view.rating != null ? ` · ${view.rating}` : ""}`, x0 + 20, 64, { size: 9, color: "#f2c94c" });

  const d = view.derived;
  const stats = [["HP", `${d.hp}`], ["DAMAGE", `+${d.damagePct}%`], ["SIDESTEP", `${d.sidestepPct}%`], ["CRIT", `${d.critPct}%`]];
  stats.forEach(([label, value], i) => {
    const sx = x0 + 20 + (i % 2) * 210, sy = 94 + Math.floor(i / 2) * 26;
    text(ctx, label, sx, sy, { size: 8, color: "#9aa3ad" });
    text(ctx, value, sx + 190, sy, { size: 10, align: "right" });
  });

  let y = 156;
  for (const slot of SLOTS) {
    const item = ITEMS[view.equipment?.[slot]];
    const border = item ? RARITY[item.rarity].hex : "#3a2a48";
    ctx.fillStyle = "#150a1c"; ctx.fillRect(x0 + 20, y, 56, 56);
    ctx.strokeStyle = border; ctx.lineWidth = 2; ctx.strokeRect(x0 + 21, y + 1, 54, 54);
    text(ctx, SLOT_NAME[slot], x0 + 92, y + 8, { size: 7, color: "#9aa3ad" });
    if (item) {
      const icon = await getIcon(item.id);
      if (icon) { ctx.imageSmoothingEnabled = false; ctx.drawImage(icon, x0 + 24, y + 4, 48, 48); }
      text(ctx, fit(ctx, item.name.toUpperCase(), w - 130, 10), x0 + 92, y + 26, { size: 10, color: RARITY[item.rarity].hex });
      const bits = Object.entries(item.stats).map(([k, v]) => `${k.slice(0, 3).toUpperCase()} +${v}`).join("  ");
      text(ctx, bits, x0 + 92, y + 46, { size: 7, color: "#d6cae6" });
    } else {
      text(ctx, "EMPTY", x0 + 92, y + 30, { size: 10, color: "#5c4a6b" });
    }
    y += 68;
  }
  if (view.perks?.length) {
    text(ctx, "PERKS", x0 + 20, y + 8, { size: 8, color: "#9aa3ad" });
    let py = y + 26;
    for (const perk of view.perks.slice(0, 4)) {
      for (const [i, line] of wrap(ctx, `${perk.name}: ${perk.text}`, w - 40, 7, 2).entries()) {
        text(ctx, line, x0 + 20, py + i * 12, { size: 7, color: i === 0 ? "#f2c94c" : "#d6cae6", outline: "#0d0010" });
      }
      py += 30;
    }
  }
  return canvas.toBuffer("image/png");
}

// ─── shop shelf (/economy shop) ──────────────────────────────────────────────

/** items = catalog entries (see items.js). Draws icons with names, rarity and prices. */
export async function renderShelf(items, title = "MENAKERI'S TREASURE SHOP") {
  ensureFont();
  const cols = 3, cw = 288, ch = 112, gap = 16, top = 64, margin = 28;
  const rows = Math.ceil(items.length / cols);
  const H = top + rows * (ch + gap) + margin - gap + 4;
  const canvas = createCanvas(CARD_W, H);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  for (let y = 0; y < H; y++) { ctx.fillStyle = mix("#0d0010", "#2a0a2e", y / H); ctx.fillRect(0, y, CARD_W, 1); }
  ctx.fillStyle = "#7a1630"; ctx.fillRect(0, 0, CARD_W, 44);
  ctx.fillStyle = "#a8243a"; for (let x = 0; x < CARD_W; x += 32) ctx.fillRect(x, 0, 16, 44);
  ctx.fillStyle = "#f2c94c"; ctx.fillRect(0, 44, CARD_W, 4);
  text(ctx, title, CARD_W / 2, 24, { size: 14, align: "center", color: "#fff1a8" });

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const x = margin + (i % cols) * (cw + gap), y = top + Math.floor(i / cols) * (ch + gap);
    const rar = RARITY[item.rarity];
    ctx.fillStyle = "rgba(13,0,16,0.85)"; ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = rar.hex; ctx.fillRect(x, y, 6, ch);
    ctx.strokeStyle = `${rar.hex}66`; ctx.lineWidth = 2; ctx.strokeRect(x + 1, y + 1, cw - 2, ch - 2);
    const rg = ctx.createRadialGradient(x + 62, y + 56, 4, x + 62, y + 56, 56);
    rg.addColorStop(0, `${rar.hex}55`); rg.addColorStop(1, `${rar.hex}00`);
    ctx.fillStyle = rg; ctx.fillRect(x + 6, y, 112, ch);
    const icon = await getIcon(item.id);
    if (icon) { ctx.imageSmoothingEnabled = false; ctx.drawImage(icon, x + 18, y + 20, 72, 72); }

    text(ctx, fit(ctx, item.name.toUpperCase(), cw - 112, 9), x + 104, y + 24, { size: 9 });
    text(ctx, `${rar.name.toUpperCase()}${item.slot ? ` · ${item.slot.toUpperCase()}` : " · CONSUMABLE"}`, x + 104, y + 46, { size: 7, color: rar.hex });
    text(ctx, `${item.price.toLocaleString()} COINS`, x + 104, y + 72, { size: 8, color: "#f2c94c" });
    text(ctx, `${item.tcPrice.toLocaleString()} CREDITS`, x + 104, y + 92, { size: 8, color: "#6fe0f0" });
  }
  return canvas.toBuffer("image/png");
}
