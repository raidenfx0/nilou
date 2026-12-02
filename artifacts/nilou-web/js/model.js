// Nilou's portrait window: her artwork inside an arch-shaped frame.
// The homepage gently zooms the portrait as you scroll through the theater scenes.
import { h } from "./lib.js";

/**
 * @param {{ poster: string }} options
 * The returned `el` is the whole portrait window.
 */
export function createModel({ poster }) {
  const posterEl = h("img", { class: "portal-poster", src: poster, alt: "Nilou", decoding: "async", draggable: "false" });
  const inner = h("div", { class: "portal" }, posterEl, h("div", { class: "portal-shade" }));
  const el = h("div", { class: "portal-wrap" }, inner);

  /** 0 = whole portrait, 1 = closest. Drives the CSS zoom on the image. */
  function setZoom(value) {
    inner.style.setProperty("--zoom", value.toFixed(3));
  }

  return {
    el,
    start() {},
    setZoom,
    setLive() {},
    get live() { return false; },
    get phase() { return "ready"; },
    destroy() {
      el.remove();
    },
  };
}
