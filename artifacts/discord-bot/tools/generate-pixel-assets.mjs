/**
 * Writes the item icons to assets/pixel/items/<id>.png (12x12, transparent background).
 *   node tools/generate-pixel-assets.mjs            regenerate every icon
 *   node tools/generate-pixel-assets.mjs --sheet    also write a scaled contact sheet to /tmp for a look
 */
import { createCanvas } from "@napi-rs/canvas";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ICONS, SIZE } from "./pixel-icons.mjs";

const outDir = fileURLToPath(new URL("../assets/pixel/items/", import.meta.url));
mkdirSync(outDir, { recursive: true });

function draw(pixels, scale = 1) {
  const canvas = createCanvas(SIZE * scale, SIZE * scale);
  const ctx = canvas.getContext("2d");
  pixels.forEach((row, y) => row.forEach((color, x) => {
    if (!color) return;
    ctx.fillStyle = color;
    ctx.fillRect(x * scale, y * scale, scale, scale);
  }));
  return canvas;
}

for (const [id, make] of Object.entries(ICONS)) {
  writeFileSync(`${outDir}${id}.png`, draw(make()).toBuffer("image/png"));
}
console.log(`Wrote ${Object.keys(ICONS).length} icons to ${outDir}`);

if (process.argv.includes("--sheet")) {
  const ids = Object.keys(ICONS), cols = 6, scale = 10, pad = 6;
  const cell = SIZE * scale + pad * 2;
  const sheet = createCanvas(cols * cell, Math.ceil(ids.length / cols) * cell);
  const ctx = sheet.getContext("2d");
  ctx.fillStyle = "#1a0f24"; ctx.fillRect(0, 0, sheet.width, sheet.height);
  ids.forEach((id, i) => ctx.drawImage(draw(ICONS[id](), scale), (i % cols) * cell + pad, Math.floor(i / cols) * cell + pad));
  writeFileSync("/tmp/icon-sheet.png", sheet.toBuffer("image/png"));
  console.log("Contact sheet: /tmp/icon-sheet.png");
}
