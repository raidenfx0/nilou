/**
 * Dresses the Nilou sprite in whatever a player has equipped.
 *   outfit    -> recolours the dress (no outfit = a plain, muted version; the Nilou Costume = her real colours)
 *   head      -> a crown/tiara/circlet drawn on top
 *   accessory -> bells on the ankles, plus its icon floating beside her
 *   prop      -> its icon floating in her hand
 * Everything is composed at 2x the sprite's own resolution so the small floating icons keep a finer
 * pixel grid than the dancer, and then scaled up with no smoothing by the card.
 */
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { fileURLToPath } from "node:url";
import { ITEMS } from "../items.js";

const asset = (p) => fileURLToPath(new URL(`../../../assets/${p}`, import.meta.url));

export const SPRITE_W = 17;
export const SPRITE_H = 20;
const PAD = { left: 8, right: 8, top: 4, bottom: 1 };
export const COMPOSITE = { w: (SPRITE_W + PAD.left + PAD.right) * 2, h: (SPRITE_H + PAD.top + PAD.bottom) * 2 };   // 66 x 50

const G = "#f2c94c", GD = "#b8860b", GL = "#fff1a8", PINK = "#ff8fa3", PINKL = "#ffd0da", ROSE = "#e84057", CYAN = "#6fe0f0", VIOLET = "#a855f7";
const FIRST_OUTFIT_ROW = 13;

// Recolouring for the dress (rows 13 and below only: never hair, face or headdress).
const SWAPS = {
  plain: {
    "#a04729": "#7c6f86", "#ffffff": "#e6e2ec", "#6ba3bc": "#8d9db0", "#9fb5cc": "#a9a9b8", "#cbd0d4": "#c4c4cc",
    "#41749f": "#63708a", "#c8b4bd": "#b9aab5", "#48bcd1": "#8fb0bb", "#aac9ce": "#b0c0c4", "#534962": "#4a4358",
  },
  dancers_veil: {
    "#a04729": "#e58aa0", "#ffffff": "#fff6f8", "#6ba3bc": "#f4c2d0", "#9fb5cc": "#ffd6e0", "#cbd0d4": "#fff0f4",
    "#41749f": "#c0607a", "#48bcd1": "#ff8fa3", "#aac9ce": "#ffd0da",
  },
  zubayr_silk: {
    "#a04729": "#2a9d8f", "#ffffff": "#fff1a8", "#6ba3bc": "#1c6e65", "#9fb5cc": "#f2c94c", "#cbd0d4": "#fff1a8",
    "#41749f": "#b8860b", "#48bcd1": "#6fe0f0", "#aac9ce": "#8fe3d8",
  },
  costume_nilou: null,   // her real colours
};

// [x, y, colour] in sprite pixels. y may be negative: that's above the sprite's head.
const bar = (y, x0, x1, c) => Array.from({ length: x1 - x0 + 1 }, (_, i) => [x0 + i, y, c]);
const OVERLAYS = {
  lotus_circlet: [
    ...bar(7, 5, 11, G), [5, 7, GD], [11, 7, GD], [8, 7, PINK],
    [7, 6, PINKL], [8, 6, PINK], [9, 6, PINKL], [8, 5, PINK],
  ],
  sunlit_tiara: [
    ...bar(0, 4, 12, G), [8, 0, GL], [4, 0, GD], [12, 0, GD],
    [4, -1, G], [6, -1, G], [8, -1, G], [10, -1, G], [12, -1, G], [8, -2, GL],
  ],
  padisarah_crown: [
    ...bar(0, 3, 13, G), [3, 0, GD], [13, 0, GD], [5, 0, ROSE], [8, 0, CYAN], [11, 0, ROSE],
    [3, -1, G], [5, -1, G], [7, -1, G], [8, -1, VIOLET], [9, -1, G], [11, -1, G], [13, -1, G],
    [5, -2, G], [8, -2, G], [11, -2, G], [8, -3, "#ffffff"],
  ],
  costume_nilou: [[4, 19, G], [6, 19, G], [10, 19, G], [12, 19, G], [6, 15, GL], [10, 15, GL], [3, 13, G], [13, 13, G]],
  rhythm_anklet: [[3, 19, G], [13, 19, G], [3, 18, GD], [13, 18, GD]],
};

let baseImage = null;
let baseData = null;
const iconCache = new Map();
const swapCache = new Map();
const composed = new Map();

async function loadBase() {
  if (baseImage) return;
  baseImage = await loadImage(asset("pixel/nilou.png"));
  const c = createCanvas(SPRITE_W, SPRITE_H);
  const ctx = c.getContext("2d");
  ctx.drawImage(baseImage, 0, 0);
  baseData = ctx.getImageData(0, 0, SPRITE_W, SPRITE_H);
}

const hex = (r, g, b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

function spriteFor(outfitId) {
  const key = outfitId in SWAPS ? outfitId : "plain";
  if (swapCache.has(key)) return swapCache.get(key);
  const swap = SWAPS[key];
  const c = createCanvas(SPRITE_W, SPRITE_H);
  const ctx = c.getContext("2d");
  const out = ctx.createImageData(SPRITE_W, SPRITE_H);
  out.data.set(baseData.data);
  if (swap) {
    for (let y = FIRST_OUTFIT_ROW; y < SPRITE_H; y++) for (let x = 0; x < SPRITE_W; x++) {
      const i = (y * SPRITE_W + x) * 4;
      if (out.data[i + 3] === 0) continue;
      const to = swap[hex(out.data[i], out.data[i + 1], out.data[i + 2])];
      if (to) [out.data[i], out.data[i + 1], out.data[i + 2]] = rgb(to);
    }
  }
  ctx.putImageData(out, 0, 0);
  swapCache.set(key, c);
  return c;
}

export async function getIcon(itemId) {
  if (iconCache.has(itemId)) return iconCache.get(itemId);
  let img = null;
  try { img = await loadImage(asset(`pixel/items/${itemId}.png`)); } catch { /* no icon for this item */ }
  iconCache.set(itemId, img);
  return img;
}

/** Keep only items that exist and are in the right slot, so stale data can never draw nonsense. */
export function cleanEquipment(equipment = {}) {
  const out = {};
  for (const slot of ["head", "outfit", "accessory", "prop"]) {
    if (ITEMS[equipment[slot]]?.slot === slot) out[slot] = equipment[slot];
  }
  return out;
}

/**
 * A canvas (COMPOSITE.w x COMPOSITE.h) of Nilou wearing the given equipment, ready to be scaled up.
 * The sprite occupies x 16..50, y 8..48 of that canvas.
 */
export async function composeDancer(equipment = {}) {
  await loadBase();
  const eq = cleanEquipment(equipment);
  const key = `${eq.head ?? ""}|${eq.outfit ?? ""}|${eq.accessory ?? ""}|${eq.prop ?? ""}`;
  if (composed.has(key)) return composed.get(key);

  const canvas = createCanvas(COMPOSITE.w, COMPOSITE.h);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;

  const ox = PAD.left * 2, oy = PAD.top * 2;
  ctx.drawImage(spriteFor(eq.outfit ?? "plain"), 0, 0, SPRITE_W, SPRITE_H, ox, oy, SPRITE_W * 2, SPRITE_H * 2);

  for (const id of [eq.outfit, eq.accessory, eq.head]) {
    for (const [x, y, color] of OVERLAYS[id] ?? []) {
      ctx.fillStyle = color;
      ctx.fillRect(ox + x * 2, oy + y * 2, 2, 2);
    }
  }
  // Floating items: the prop in her right hand, the accessory beside her left.
  const handY = oy + 11 * 2 - 6;
  if (eq.prop) { const icon = await getIcon(eq.prop); if (icon) ctx.drawImage(icon, ox + SPRITE_W * 2 - 2, handY); }
  if (eq.accessory) { const icon = await getIcon(eq.accessory); if (icon) ctx.drawImage(icon, ox - 10, handY + 2); }

  composed.set(key, canvas);
  return canvas;
}

export const DANCER_ORIGIN = { x: PAD.left * 2, y: PAD.top * 2, w: SPRITE_W * 2, h: SPRITE_H * 2 };
