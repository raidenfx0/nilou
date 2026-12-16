/**
 * Pixel-art item icons (12x12), defined as code so they're easy to tweak and regenerate:
 *   node tools/generate-pixel-assets.mjs
 * Every icon is drawn inside a 10x10 area and gets a dark outline, which is what keeps them
 * readable at small sizes. All designs are original to this project.
 */

export const SIZE = 12;

export const C = {
  k: "#2b1d3a",                                   // outline
  w: "#ffffff", cream: "#fbefdf",
  gold: "#f2c94c", goldD: "#b8860b", goldL: "#fff1a8",
  rose: "#e84057", roseD: "#a8243a", pink: "#ff8fa3", pinkL: "#ffd0da",
  blue: "#4a90d9", blueD: "#2a5fa0", cyan: "#6fe0f0", cyanD: "#2a9ab0",
  teal: "#2a9d8f", tealD: "#1c6e65",
  violet: "#a855f7", violetD: "#6b2fb0",
  brown: "#a04729", brownD: "#6b2d14",
  leaf: "#4caf50", leafD: "#2e7d32",
  grey: "#9aa3ad", greyD: "#5c6670",
};

class Grid {
  constructor() { this.px = Array.from({ length: SIZE }, () => Array(SIZE).fill(null)); }
  set(x, y, c) { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < SIZE && y < SIZE) this.px[y][x] = c; return this; }
  get(x, y) { return x >= 0 && y >= 0 && x < SIZE && y < SIZE ? this.px[y][x] : null; }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c); return this; }
  disc(cx, cy, r, c) {
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) this.set(x, y, c);
    return this;
  }
  ring(cx, cy, r, c, t = 1) {
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const d = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
      if (d <= r && d > r - t) this.set(x, y, c);
    }
    return this;
  }
  line(x0, y0, x1, y1, c) {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) || 1;
    for (let i = 0; i <= n; i++) this.set(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, c);
    return this;
  }
  /** Filled convex polygon. */
  poly(points, c) {
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      let inside = true;
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i], [bx, by] = points[(i + 1) % points.length];
        if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < -0.001) { inside = false; break; }
      }
      if (inside) this.set(x, y, c);
    }
    return this;
  }
  /** Draw ASCII rows at (x0, y0): each character is looked up in `legend` ('.' is empty). */
  art(rows, legend, x0 = 0, y0 = 0) {
    rows.forEach((row, j) => [...row].forEach((ch, i) => { if (ch !== "." && legend[ch]) this.set(x0 + i, y0 + j, legend[ch]); }));
    return this;
  }
  erase(fn) { for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if (fn(x, y)) this.px[y][x] = null; return this; }
  /** Dark outline around everything drawn so far. */
  outline(c = C.k) {
    const mark = [];
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      if (this.px[y][x]) continue;
      if (this.get(x - 1, y) || this.get(x + 1, y) || this.get(x, y - 1) || this.get(x, y + 1)) mark.push([x, y]);
    }
    for (const [x, y] of mark) this.px[y][x] = c;
    return this;
  }
}

const icon = (fn) => () => { const g = new Grid(); fn(g); return g.outline().px; };

export const ICONS = {
  // ── consumables ───────────────────────────────────────────────────────────
  grace_blessing: icon((g) => {                     // a pink blossom
    for (const [x, y] of [[6, 3], [3, 5.5], [9, 5.5], [4.3, 8.8], [7.7, 8.8]]) g.disc(x, y, 2.1, C.pink);
    g.disc(6, 6, 2.2, C.gold).disc(5.5, 5.5, 1, C.goldL);
    g.set(3, 5, C.pinkL).set(6, 2, C.pinkL).set(9, 5, C.pinkL);
  }),
  moonlit_applause: icon((g) => {                   // a crescent moon with sparkles
    g.disc(5.5, 6, 4.4, C.goldL).erase((x, y) => (x - 7.6) ** 2 + (y - 5) ** 2 <= 3.9 ** 2);
    for (let y = 2; y <= 10; y++) { for (let x = 1; x <= 9; x++) if (g.get(x, y) === C.goldL && !g.get(x - 1, y)) g.set(x, y, C.gold); }
    g.set(9, 2, C.w).set(10, 8, C.w).set(8, 6, C.goldL);
  }),
  padisarah_bouquet: icon((g) => {                  // three blooms in teal wrapping
    g.poly([[2.5, 6], [9.5, 6], [6, 11]], C.teal).line(3, 6, 6, 10, C.tealD).line(9, 6, 6, 10, C.tealD);
    g.disc(4, 4, 1.9, C.rose).disc(8, 4, 1.9, C.pink).disc(6, 2.6, 1.8, C.violet);
    g.set(4, 4, C.gold).set(8, 4, C.gold).set(6, 3, C.goldL);
    g.set(5, 6, C.leaf).set(7, 6, C.leaf).rect(5, 8, 2, 1, C.gold);
  }),
  curtain_call: icon((g) => {                       // stage curtains parted over a golden star
    g.rect(1, 1, 10, 1, C.gold);
    g.rect(1, 2, 4, 8, C.rose).rect(7, 2, 4, 8, C.rose);
    for (const x of [2, 8]) g.rect(x, 2, 1, 8, C.roseD);
    g.set(4, 9, C.roseD).set(7, 9, C.roseD);
    g.rect(5, 2, 2, 8, C.violetD);
    g.set(5.5, 5, C.goldL).set(5, 5, C.gold).set(6, 5, C.gold).set(5.5, 4, C.gold).set(5.5, 6, C.gold);
    g.rect(1, 10, 2, 1, C.gold).rect(9, 10, 2, 1, C.gold);
  }),
  spotlight_elixir: icon((g) => {                   // a round flask of golden light
    g.rect(5, 1, 2, 1, C.brown).rect(5, 2, 2, 2, C.cream);
    g.disc(6, 7, 3.6, C.gold).rect(4, 4, 4, 1, C.gold);
    g.disc(6, 8, 2.6, C.goldL);
    g.set(4, 6, C.w).set(4, 7, C.w).set(8, 4, C.w);
    g.set(9, 3, C.w).set(2, 9, C.w);
  }),
  lotus_tonic: icon((g) => {                        // a slim bottle of pink-cyan tonic
    g.rect(5, 1, 2, 1, C.brown).rect(5, 2, 2, 2, C.cream);
    g.rect(3, 4, 6, 6, C.cyan).rect(3, 4, 6, 1, C.cyanD).rect(3, 9, 6, 1, C.cyanD);
    g.rect(4, 6, 4, 3, C.pink);
    g.set(5.5, 7, C.pinkL).set(6, 7, C.pinkL).set(4, 5, C.w).set(4, 6, C.w);
  }),

  // ── headpieces ────────────────────────────────────────────────────────────
  lotus_circlet: icon((g) => {                      // a gold band with a pink lotus
    g.rect(1, 6, 10, 2, C.gold).rect(2, 8, 8, 1, C.goldD).set(1, 7, C.goldD).set(10, 7, C.goldD);
    g.set(6, 1, C.pink).set(5, 2, C.pink).set(6, 2, C.pinkL).set(7, 2, C.pink);
    g.set(4, 3, C.pink).set(5, 3, C.pink).set(6, 3, C.pinkL).set(7, 3, C.pink).set(8, 3, C.pink);
    g.set(5, 4, C.pink).set(6, 4, C.pink).set(7, 4, C.pink).set(6, 5, C.gold).set(6, 7, C.goldL);
  }),
  sunlit_tiara: icon((g) => {                       // a tiara with a rising sun
    g.rect(1, 8, 10, 2, C.gold).rect(2, 10, 8, 1, C.goldD);
    for (const [x, h] of [[1, 2], [3, 4], [5.5, 6], [8, 4], [10, 2]]) g.rect(Math.round(x), 8 - h, 1, h, C.gold);
    g.rect(5, 2, 2, 6, C.gold);
    g.disc(6, 5.5, 1.8, C.goldL).set(6, 1, C.gold).set(5.5, 5.5, C.w);
    g.set(3, 4, C.goldL).set(9, 4, C.goldL);
  }),
  padisarah_crown: icon((g) => {                    // a tall royal crown with gems
    g.rect(1, 8, 10, 2, C.gold).rect(1, 10, 10, 1, C.goldD);
    for (const [x, h] of [[1, 4], [3, 5], [5, 7], [7, 5], [10, 4]]) g.rect(x, 8 - h, 1 + (x === 5 ? 2 : 0), h, C.gold);
    g.set(6, 1, C.w).set(2, 3, C.goldL).set(9, 3, C.goldL);
    g.set(3, 9, C.rose).set(6, 9, C.cyan).set(9, 9, C.rose).set(6, 6, C.violet).set(5, 6, C.violetD).set(7, 6, C.violetD);
  }),

  // ── outfits ───────────────────────────────────────────────────────────────
  dancers_veil: icon((g) => {                       // a flowing pink veil
    g.rect(1, 1, 10, 2, C.pink);
    g.poly([[1, 3], [11, 3], [11, 10], [1, 10]], C.pinkL);
    g.erase((x, y) => y >= 9 && (x + Math.floor(y)) % 3 === 0);
    for (const x of [3, 6, 9]) { g.line(x, 3, x - 1, 9, C.pink); }
    g.rect(1, 1, 10, 1, C.rose);
    g.set(2, 5, C.w).set(7, 6, C.w).set(5, 4, C.w);
  }),
  zubayr_silk: icon((g) => {                        // a teal-and-gold dress
    g.rect(4, 1, 4, 3, C.teal).rect(5, 1, 2, 1, C.cream);
    g.rect(4, 4, 4, 1, C.gold);
    g.poly([[4, 5], [8, 5], [11, 10], [1, 10]], C.teal);
    g.line(6, 5, 6, 10, C.tealD).line(5, 5, 3, 10, C.tealD).line(7, 5, 9, 10, C.tealD);
    g.rect(1, 9, 10, 1, C.gold);
    g.set(6, 3, C.goldL).set(5, 2, C.tealD).set(7, 2, C.tealD);
  }),
  costume_nilou: icon((g) => {                      // the Divine Damsel's red-and-white costume
    g.rect(3, 1, 6, 1, C.w).rect(2, 2, 8, 2, C.w);
    g.rect(4, 2, 4, 3, C.rose).set(6, 3, C.cyan).set(6, 2, C.gold);
    g.poly([[4, 5], [8, 5], [11, 10], [1, 10]], C.rose);
    g.line(6, 5, 6, 10, C.roseD).line(5, 5, 3, 10, C.roseD).line(7, 5, 9, 10, C.roseD);
    g.rect(1, 9, 10, 1, C.gold).rect(2, 4, 1, 3, C.cyan).rect(9, 4, 1, 3, C.cyan);
    g.set(2, 2, C.cyan).set(9, 2, C.cyan);
  }),

  // ── accessories ───────────────────────────────────────────────────────────
  rhythm_anklet: icon((g) => {                      // a gold anklet with three little bells
    for (let a = 0; a < 360; a += 4) {                // a wide oval ring seen from the side
      const rad = (a * Math.PI) / 180;
      g.set(5.5 + Math.cos(rad) * 4.6, 3.6 + Math.sin(rad) * 2.6, C.gold);
      g.set(5.5 + Math.cos(rad) * 3.9, 3.6 + Math.sin(rad) * 1.9, C.gold);
    }
    g.set(2, 2, C.goldL).set(3, 1, C.goldL).set(8, 6, C.goldD).set(4, 6, C.goldD);
    for (const x of [2.5, 5.5, 8.5]) { g.line(x, 6, x, 7, C.goldD); g.disc(x, 8.7, 1.3, C.gold).set(x, 9, C.goldD); g.set(x - 0.5, 8, C.goldL); }
  }),
  stage_relic: icon((g) => {                        // a golden star with a violet gem
    g.art([
      ".....gg.....",
      ".....gg.....",
      "....gggg....",
      "gggggggggggg",
      ".gggggggggg.",
      "..gggggggg..",
      "..gggggggg..",
      ".ggg....ggg.",
      ".gg......gg.",
    ], { g: C.gold }, 0, 1);
    g.set(5, 4, C.goldL).set(6, 3, C.goldL).set(2, 5, C.goldL).set(9, 7, C.goldD).set(8, 8, C.goldD);
    g.disc(5.5, 6, 1.3, C.violet).set(5, 5, C.pinkL);
  }),
  hydro_pearl: icon((g) => {                        // a pearl pendant in a gold setting
    g.ring(6, 2.4, 1.7, C.gold, 1.1);
    g.disc(6, 7, 4.6, C.goldD).disc(6, 7, 3.9, C.gold).disc(6, 7, 3.2, "#d7f6fb");
    g.disc(6.5, 7.6, 2.2, C.w).disc(6, 7, 3.2, "#d7f6fb").disc(6.6, 7.7, 2.0, C.w);
    g.set(4, 5, C.cyan).set(4, 6, C.cyan).set(8, 9, C.cyanD).set(7, 9, C.cyanD);
    g.set(6, 4.2, C.cyan);
  }),

  // ── props ─────────────────────────────────────────────────────────────────
  silk_fan: icon((g) => {                           // a painted folding fan
    const bx = 6, by = 10;
    for (let a = 200; a <= 340; a += 3) {
      const rad = (a * Math.PI) / 180;
      for (let r = 2; r <= 8.5; r += 0.5) g.set(bx + Math.cos(rad) * r, by + Math.sin(rad) * r, (Math.round(a / 20) % 2) ? C.pink : C.pinkL);
    }
    for (const a of [210, 240, 270, 300, 330]) {
      const rad = (a * Math.PI) / 180;
      g.line(bx, by, bx + Math.cos(rad) * 8.5, by + Math.sin(rad) * 8.5, C.rose);
    }
    g.rect(5, 9, 2, 2, C.brown).set(6, 8, C.gold);
  }),
  water_orb: icon((g) => {                          // a sphere of dancing water
    g.disc(6, 6, 4.6, C.blueD).disc(6, 6, 3.9, C.blue).disc(5.5, 6.5, 2.8, C.cyan);
    g.set(4, 4, C.w).set(5, 4, C.w).set(4, 5, C.w).set(8, 8, C.cyanD).set(7, 9, C.cyanD);
    g.set(10, 2, C.cyan).set(1, 9, C.cyan).set(10, 9, C.blue);
  }),
  golden_prop: icon((g) => {                        // a golden theater mask
    g.disc(6, 5.6, 4.4, C.gold).rect(2, 3, 8, 6, C.gold).erase((x, y) => y >= 9 && (x < 3 || x > 8));
    g.rect(2, 8, 8, 1, C.goldD).rect(4, 9, 4, 1, C.goldD);
    g.rect(3, 4, 2, 2, C.k).rect(7, 4, 2, 2, C.k).set(3, 4, C.goldD).set(8, 4, C.goldD);
    g.set(4, 7, C.k).set(5, 8, C.k).set(6, 8, C.k).set(7, 7, C.k);
    g.set(6, 1, C.rose).set(5, 1, C.goldL).set(7, 1, C.goldL).set(2, 2, C.goldL).set(9, 2, C.goldL);
    g.set(5.5, 3, C.goldL);
  }),
};
