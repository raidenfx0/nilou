// One place that makes the bot's own font available to every picture it draws.
//
// The host may have no good fonts at all (a bare Linux image), so Inter (SIL Open
// Font License, see src/assets/fonts/Inter-OFL.txt) ships with the bot. Any extra
// .ttf, .otf, .woff or .woff2 file dropped into src/assets/fonts is registered too.
import { GlobalFonts } from "@napi-rs/canvas";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "fonts");

/** CSS font stack: our Inter first, then whatever the host happens to have. */
export const FAMILY = '"Inter", "DejaVu Sans", "Liberation Sans", "Noto Sans", sans-serif';

/** `font(22, 600)` -> `600 22px "Inter", ...` for a canvas context. */
export const font = (size, weight = 400) => `${weight} ${size}px ${FAMILY}`;

let registered = null;

/**
 * Registers the bundled fonts once. Returns the file names that were accepted, so a
 * test (or a curious owner) can see what the picture code will use. Never throws:
 * a missing font only means a plainer fallback.
 */
export function ensureFonts() {
  if (registered) return registered;
  registered = [];
  try {
    if (!existsSync(FONT_DIR)) return registered;
    for (const file of readdirSync(FONT_DIR).sort()) {
      if (!/\.(ttf|otf|woff2?)$/i.test(file)) continue;
      const alias = /^inter-/i.test(file) ? "Inter" : undefined;
      const ok = alias
        ? GlobalFonts.registerFromPath(join(FONT_DIR, file), alias)
        : GlobalFonts.registerFromPath(join(FONT_DIR, file));
      if (ok) registered.push(file);
    }
  } catch {
    /* fonts are optional */
  }
  return registered;
}
