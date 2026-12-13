import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { STAT_NAMES, ENKA_CDN } from "./genshinData.js";

// ── Look ─────────────────────────────────────────────────────────────────────
// Quiet and neutral: one dark surface, hairline dividers, white and grey text.
// The only colour is a warm gold used for crit lines and Crit Value.
const W = 1360;
const H = 600;
const BG     = "#0e0f12";
const TEXT   = "#f4f4f5";
const MUTED  = "#8e929b";
const LINE   = "rgba(255,255,255,0.08)";
const SOFT   = "rgba(255,255,255,0.05)";
const ACCENT = "#f0c987";

// Optional: drop any .ttf or .otf files into src/assets/fonts and they are used
// first. Without them the card falls back to whatever fonts the host has.
const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "fonts");
try {
  if (existsSync(FONT_DIR)) {
    for (const file of readdirSync(FONT_DIR)) {
      if (/\.(ttf|otf)$/i.test(file)) GlobalFonts.registerFromPath(join(FONT_DIR, file));
    }
  }
} catch { /* fonts are optional */ }

const FAMILY = '"Inter", "DejaVu Sans", "Liberation Sans", "Noto Sans", sans-serif';
const font = (size, weight = 400) => `${weight} ${size}px ${FAMILY}`;

// ── Pictures ─────────────────────────────────────────────────────────────────
const imageCache = new Map(); // url -> Image (small and bounded)

async function fetchImage(url) {
  if (imageCache.has(url)) return imageCache.get(url);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "NilouBot/1.0 (Discord Bot)" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const img = await loadImage(Buffer.from(await res.arrayBuffer()));
    if (imageCache.size >= 120) imageCache.delete(imageCache.keys().next().value);
    imageCache.set(url, img);
    return img;
  } catch {
    return null;
  }
}

async function firstImage(load, urls) {
  for (const url of urls) {
    const img = await load(url);
    if (img) return { img, url };
  }
  return null;
}

// The large character artwork. Needs the short art name (e.g. "Ayaka").
export function artUrls(character) {
  if (!character?.artKey) return [];
  const file = `UI_Gacha_AvatarImg_${character.artKey}.png`;
  return [`${ENKA_CDN}/${file}`, `https://gi.yatta.moe/assets/UI/${file}`];
}

const warnedArt = new Set();

// ── Formatting ───────────────────────────────────────────────────────────────
const isPercent = (key) =>
  /_PERCENT$|CRITICAL|CHARGE_EFFICIENCY|HEAL_ADD|ADD_HURT/.test(key);

const SHORT = {
  FIGHT_PROP_HP: "HP", FIGHT_PROP_HP_PERCENT: "HP%",
  FIGHT_PROP_ATTACK: "ATK", FIGHT_PROP_ATTACK_PERCENT: "ATK%",
  FIGHT_PROP_DEFENSE: "DEF", FIGHT_PROP_DEFENSE_PERCENT: "DEF%",
  FIGHT_PROP_ELEMENT_MASTERY: "EM",
  FIGHT_PROP_CRITICAL: "CR", FIGHT_PROP_CRITICAL_HURT: "CD",
  FIGHT_PROP_CHARGE_EFFICIENCY: "ER",
};

export function fmtValue(key, value) {
  return isPercent(key) ? `${Number(value).toFixed(1)}%` : Math.round(value).toLocaleString("en-US");
}

const plain = (s) => String(s).replace(/%$/, "");
const noEmoji = (s) => String(s).replace(/^[^\p{L}\p{N}]+/u, "").trim();

// One line about the weapon, shared with the text fallback in /build.
export function weaponSummary(character) {
  const w = character?.weapon;
  if (!w) return "No weapon data";
  const bits = [];
  bits.push(weaponLabel(w));
  bits.push(`R${w.refinement}`);
  bits.push(`Lv. ${w.level}${w.maxLevel ? `/${w.maxLevel}` : ""}`);
  const base = (w.stats || []).find((s) => s.key === "FIGHT_PROP_BASE_ATTACK");
  const sub = (w.stats || []).find((s) => s.key !== "FIGHT_PROP_BASE_ATTACK");
  if (base) bits.push(`ATK ${Math.round(base.value)}`);
  if (sub) bits.push(`${STAT_NAMES[sub.key] || sub.key} ${fmtValue(sub.key, sub.value)}`);
  return bits.join(" · ");
}

// Weapon name, or the weapon type taken from the icon name when the name is unknown.
function weaponLabel(w) {
  if (w.name) return w.name;
  const type = /^UI_EquipIcon_([A-Za-z]+)_/.exec(w.icon || "")?.[1];
  return type || "Weapon";
}

const SLOTS = [
  ["EQUIP_BRACER", "Flower"],
  ["EQUIP_NECKLACE", "Feather"],
  ["EQUIP_SHOES", "Sands"],
  ["EQUIP_RING", "Goblet"],
  ["EQUIP_DRESS", "Circlet"],
];

// ── Drawing helpers ──────────────────────────────────────────────────────────
function fit(ctx, text, maxWidth, size, weight, min = 14) {
  let s = size;
  ctx.font = font(s, weight);
  while (ctx.measureText(text).width > maxWidth && s > min) {
    s -= 1;
    ctx.font = font(s, weight);
  }
  return s;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawIcon(ctx, img, x, y, size) {
  ctx.fillStyle = SOFT;
  roundRect(ctx, x, y, size, size, 12);
  ctx.fill();
  if (!img) return;
  ctx.save();
  roundRect(ctx, x, y, size, size, 12);
  ctx.clip();
  ctx.drawImage(img, x, y, size, size);
  ctx.restore();
}

function hline(ctx, x1, x2, y) {
  ctx.fillStyle = LINE;
  ctx.fillRect(x1, y, x2 - x1, 1);
}

/**
 * Draws the build card and returns a PNG buffer.
 * `options.fetchImage(url)` can replace the network loader (used by tests).
 */
export async function generateBuildCard(character, playerInfo, hideDetails = false, options = {}) {
  const load = options.fetchImage ?? fetchImage;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");

  // Load every picture at once instead of one after another.
  const weaponUrl = character.weapon?.icon ? `${ENKA_CDN}/${character.weapon.icon}.png` : null;
  const byType = Object.fromEntries((character.artifacts || []).map((a) => [a.equipType, a]));
  const [art, weaponImg, ...artifactImgs] = await Promise.all([
    firstImage(load, artUrls(character)),
    weaponUrl ? load(weaponUrl) : null,
    ...SLOTS.map(([type]) => {
      const icon = byType[type]?.icon;
      return icon ? load(`${ENKA_CDN}/${icon}.png`) : null;
    }),
  ]);

  if (!art && character.artKey && !warnedArt.has(character.avatarId)) {
    warnedArt.add(character.avatarId);
    console.warn(`[build-card] no artwork found for ${character.name}; tried: ${artUrls(character).join(", ")}`);
  }

  // Surface
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);

  // ── Left: character artwork fading into the surface ────────────────────────
  const ART_W = 440;
  const MX = 470;
  const MW = 320;
  if (art) {
    const { img } = art;
    const scale = Math.max(ART_W / img.width, H / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, ART_W, H);
    ctx.clip();
    ctx.drawImage(img, (ART_W - dw) / 2, (H - dh) / 2, dw, dh);
    ctx.restore();

    const right = ctx.createLinearGradient(ART_W - 240, 0, ART_W, 0);
    right.addColorStop(0, "rgba(14,15,18,0)");
    right.addColorStop(1, BG);
    ctx.fillStyle = right;
    ctx.fillRect(ART_W - 240, 0, 240, H);

    const bottom = ctx.createLinearGradient(0, H - 250, 0, H);
    bottom.addColorStop(0, "rgba(14,15,18,0)");
    bottom.addColorStop(1, "rgba(14,15,18,0.94)");
    ctx.fillStyle = bottom;
    ctx.fillRect(0, H - 250, ART_W, 250);
  }

  // Name, constellation, level, talents
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  const nameY = art ? H - 88 : H / 2 - 8;
  ctx.fillStyle = TEXT;
  fit(ctx, character.name, MX - 56, 46, 700, 26);
  ctx.fillText(character.name, 40, nameY);

  const level = `Lv. ${character.level}${character.maxLevel ? `/${character.maxLevel}` : ""}`;
  const meta = [`C${character.constellations || 0}`, level];
  if (character.talents) meta.push(`Talents ${character.talents.join(" / ")}`);
  ctx.fillStyle = MUTED;
  fit(ctx, meta.join("   ·   "), MX - 56, 22, 400, 15);
  ctx.fillText(meta.join("   ·   "), 40, nameY + 36);

  // ── Middle: weapon and stats ───────────────────────────────────────────────
  const w = character.weapon;
  if (w) {
    drawIcon(ctx, weaponImg, MX, 40, 96);

    const textX = MX + 114;
    const textW = MX + MW - textX;
    ctx.fillStyle = TEXT;
    const label = weaponLabel(w);
    fit(ctx, label, textW, 26, 700, 17);
    ctx.fillText(label, textX, 70);

    ctx.fillStyle = MUTED;
    ctx.font = font(19, 400);
    ctx.fillText(`R${w.refinement}   ·   Lv. ${w.level}${w.maxLevel ? `/${w.maxLevel}` : ""}`, textX, 99);

    const base = (w.stats || []).find((s) => s.key === "FIGHT_PROP_BASE_ATTACK");
    const sub = (w.stats || []).find((s) => s.key !== "FIGHT_PROP_BASE_ATTACK");
    const parts = [];
    if (base) parts.push(`ATK ${Math.round(base.value)}`);
    if (sub) parts.push(`${SHORT[sub.key] || STAT_NAMES[sub.key] || sub.key} ${fmtValue(sub.key, sub.value)}`);
    ctx.fillText(parts.join("   ·   "), textX, 128);
  } else {
    ctx.fillStyle = MUTED;
    ctx.font = font(20, 400);
    ctx.fillText("No weapon data", MX, 70);
  }

  hline(ctx, MX, MX + MW, 168);

  const stats = [
    ["Max HP", Math.round(character.hp).toLocaleString("en-US")],
    ["ATK", Math.round(character.atk).toLocaleString("en-US")],
    ["DEF", Math.round(character.def).toLocaleString("en-US")],
    ["Elemental Mastery", String(Math.round(character.em))],
    ["CRIT Rate", `${character.critRate}%`],
    ["CRIT DMG", `${character.critDmg}%`],
    ["Energy Recharge", `${character.er}%`],
  ];
  if (Number(character.elementBonus) > 0 && character.elementName) {
    stats.push([`${character.elementName} DMG Bonus`, `${character.elementBonus}%`]);
  }

  let y = 212;
  for (const [label, value] of stats) {
    ctx.textAlign = "left";
    ctx.fillStyle = MUTED;
    ctx.font = font(21, 400);
    ctx.fillText(label, MX, y);
    ctx.textAlign = "right";
    ctx.fillStyle = TEXT;
    ctx.font = font(24, 700);
    ctx.fillText(value, MX + MW, y);
    y += 42;
  }

  // Total Crit Value under the stats
  hline(ctx, MX, MX + MW, 524);
  ctx.textAlign = "left";
  ctx.fillStyle = MUTED;
  ctx.font = font(21, 400);
  ctx.fillText("Total CV", MX, 558);
  ctx.textAlign = "right";
  ctx.fillStyle = ACCENT;
  ctx.font = font(26, 700);
  ctx.fillText(String(character.totalCV), MX + MW, 558);

  // ── Right: five artifacts ──────────────────────────────────────────────────
  const AX = 830;
  const AW = W - 36 - AX;
  const ROW = 104;
  const TOP = 40;

  SLOTS.forEach(([type, slotName], i) => {
    const art = byType[type];
    const top = TOP + i * ROW;
    if (i > 0) hline(ctx, AX, AX + AW, top - 6);

    ctx.textAlign = "left";
    if (!art) {
      ctx.fillStyle = MUTED;
      ctx.font = font(20, 400);
      ctx.fillText(`${slotName}: no artifact`, AX, top + 56);
      return;
    }

    drawIcon(ctx, artifactImgs[i], AX, top + 12, 64);

    const mainKey = art.mainStat?.key;
    const mx = AX + 80;
    if (mainKey) {
      ctx.fillStyle = TEXT;
      ctx.font = font(32, 700);
      ctx.fillText(fmtValue(mainKey, art.mainStat.value), mx, top + 46);
      ctx.fillStyle = MUTED;
      ctx.font = font(17, 400);
      ctx.fillText(plain(STAT_NAMES[mainKey] || mainKey), mx, top + 70);
    }
    ctx.fillStyle = ACCENT;
    ctx.font = font(17, 700);
    ctx.fillText(`CV ${art.cv}`, mx, top + 92);

    // Substats in two columns
    const colX = [AX + 212, AX + 212 + 140];
    const colW = 130;
    (art.subStats || []).slice(0, 4).forEach((sub, n) => {
      const cx = colX[n % 2];
      const cy = top + 40 + Math.floor(n / 2) * 34;
      const crit = sub.key === "FIGHT_PROP_CRITICAL" || sub.key === "FIGHT_PROP_CRITICAL_HURT";
      ctx.textAlign = "left";
      ctx.fillStyle = crit ? ACCENT : MUTED;
      ctx.font = font(19, crit ? 700 : 400);
      ctx.fillText(SHORT[sub.key] || plain(STAT_NAMES[sub.key] || sub.key), cx, cy);
      ctx.textAlign = "right";
      ctx.fillStyle = crit ? ACCENT : TEXT;
      ctx.font = font(19, crit ? 700 : 400);
      ctx.fillText(`+${fmtValue(sub.key, sub.value)}`, cx + colW, cy);
    });
  });

  // ── Footer ─────────────────────────────────────────────────────────────────
  ctx.font = font(15, 400);
  ctx.fillStyle = MUTED;
  ctx.textAlign = "left";
  ctx.fillText("Data by Enka.Network  ·  Art © HoYoverse", MX, H - 14);
  if (!hideDetails && playerInfo) {
    ctx.textAlign = "right";
    ctx.fillText(`UID ${playerInfo.uid}  ·  ${playerInfo.nickname}`, W - 36, H - 14);
  }

  return canvas.toBuffer("image/png");
}

export { noEmoji };
