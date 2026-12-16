/**
 * Turn a pixel-art screenshot (a square grid with a flat background colour) into a clean transparent
 * sprite, by sampling the middle of every grid cell.
 *   node tools/extract-sprite.mjs <input.png> <output.png> [gridSize=29] [bgHex=#238e98] [rowStart=5] [rowEnd=24]
 * The defaults reproduce assets/pixel/nilou.png from the original artwork. Rows outside
 * rowStart..rowEnd are ignored (that's where the artist's watermark text sits).
 */
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { writeFileSync } from "node:fs";

const [input, output, gridArg = "29", bgArg = "#238e98", r0Arg = "5", r1Arg = "24"] = process.argv.slice(2);
if (!input || !output) { console.error("usage: extract-sprite.mjs <input.png> <output.png> [grid] [bg] [rowStart] [rowEnd]"); process.exit(1); }

const N = Number(gridArg), rowStart = Number(r0Arg), rowEnd = Number(r1Arg);
const bg = [1, 3, 5].map((i) => parseInt(bgArg.slice(i, i + 2), 16));
const img = await loadImage(input);
const src = createCanvas(img.width, img.height);
const sctx = src.getContext("2d");
sctx.drawImage(img, 0, 0);
const data = sctx.getImageData(0, 0, img.width, img.height).data;
const cw = img.width / N, ch = img.height / N;

const median = (a) => a.sort((x, y) => x - y)[a.length >> 1];
const cells = [];
for (let r = rowStart; r <= rowEnd; r++) for (let c = 0; c < N; c++) {
  const cx = Math.floor((c + 0.5) * cw), cy = Math.floor((r + 0.5) * ch);
  const ch3 = [[], [], []];
  for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
    const i = ((cy + dy) * img.width + (cx + dx)) * 4;
    for (let k = 0; k < 3; k++) ch3[k].push(data[i + k]);
  }
  const rgb = ch3.map(median);
  if (rgb.reduce((s, v, k) => s + Math.abs(v - bg[k]), 0) < 45) continue;     // background
  cells.push({ r, c, rgb });
}
// Merge near-identical colours (anti-aliasing noise) so the sprite has a tidy palette.
const palette = [];
const snap = (rgb) => {
  for (const p of palette) if (rgb.reduce((s, v, k) => s + Math.abs(v - p[k]), 0) < 24) return p;
  palette.push(rgb); return rgb;
};
cells.forEach((cell) => { cell.rgb = snap(cell.rgb); });

const minR = Math.min(...cells.map((x) => x.r)), maxR = Math.max(...cells.map((x) => x.r));
const minC = Math.min(...cells.map((x) => x.c)), maxC = Math.max(...cells.map((x) => x.c));
const out = createCanvas(maxC - minC + 1, maxR - minR + 1);
const octx = out.getContext("2d");
for (const { r, c, rgb } of cells) { octx.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`; octx.fillRect(c - minC, r - minR, 1, 1); }
writeFileSync(output, out.toBuffer("image/png"));
console.log(`${out.width}x${out.height} sprite, ${palette.length} colours -> ${output}`);
