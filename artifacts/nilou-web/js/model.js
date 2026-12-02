// Nilou's 3D model: a Sketchfab embed inside an arch-shaped window.
// The homepage zooms the model's camera as you scroll. While the model loads, or if Sketchfab
// can't be reached, the window shows the portrait from /assets/nilou.jpg instead.
import { h } from "./lib.js";

export const MODEL_UID = "885f890fa4f24ca5af9eedb0a48fd005";
export const MODEL_CREDIT = {
  title: "nilou",
  author: "akihiroochi",
  url: "https://sketchfab.com/3d-models/nilou-885f890fa4f24ca5af9eedb0a48fd005",
  authorUrl: "https://sketchfab.com/akihiroochi",
};

const API_VERSION = "1.12.1";
const API_SRC = `https://static.sketchfab.com/api/sketchfab-viewer-${API_VERSION}.js`;

// Zoom tuning. The camera starts wherever the model's owner framed it. At full zoom it sits this
// fraction of the way from there to the model (1 = no zoom, lower = closer).
export const ZOOM_MIN = 0.5;

// Sketchfab hides its title bar and buttons for some accounts only, so the picture is drawn a bit
// taller than the window and the edges are cropped away.
const OPTIONS = {
  preload: 1,
  transparent: 1,
  dnt: 1,
  scrollwheel: 0,
  ui_controls: 0,
  ui_infos: 0,
  ui_stop: 0,
  ui_watermark: 0,
  ui_watermark_link: 0,
  ui_hint: 0,
  ui_help: 0,
  ui_settings: 0,
  ui_vr: 0,
  ui_ar: 0,
  ui_fullscreen: 0,
  ui_annotations: 0,
  ui_inspector: 0,
};

let apiPromise = null;
function loadApi() {
  if (window.Sketchfab) return Promise.resolve(window.Sketchfab);
  if (!apiPromise) {
    apiPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = API_SRC;
      script.async = true;
      script.onload = () => (window.Sketchfab ? resolve(window.Sketchfab) : reject(new Error("Sketchfab API missing")));
      script.onerror = () => { apiPromise = null; reject(new Error("Sketchfab API blocked")); };
      document.head.append(script);
    });
  }
  return apiPromise;
}

const lerp3 = (a, b, f) => [0, 1, 2].map((i) => b[i] + (a[i] - b[i]) * f);

/**
 * @param {{ poster: string }} options
 * The returned `el` is the whole window. Put it anywhere, then call `start()`.
 */
export function createModel({ poster }) {
  const posterEl = h("img", { class: "portal-poster", src: poster, alt: "Nilou", decoding: "async", draggable: "false" });
  const frame = h("iframe", {
    class: "portal-frame",
    title: "Nilou, interactive 3D model",
    allow: "autoplay; fullscreen; xr-spatial-tracking",
    allowfullscreen: true,
    tabindex: "-1",
  });
  const status = h("span", { class: "portal-status" });
  const turn = h("button", { class: "portal-turn", type: "button", "aria-pressed": "false", hidden: true }, "Drag to turn Nilou");
  const credit = h("a", { class: "portal-credit", href: MODEL_CREDIT.url, target: "_blank", rel: "noopener nofollow" }, "3D model by ", MODEL_CREDIT.author);
  const inner = h("div", { class: "portal" }, posterEl, frame, h("div", { class: "portal-shade" }), status);
  const el = h("div", { class: "portal-wrap" }, inner, h("div", { class: "portal-tools" }, turn, credit));

  let phase = "idle"; // idle -> loading -> ready | failed
  let api = null;
  let base = null;
  let live = false;
  let zoom = 0;
  let sentZoom = -1;
  let lastSent = 0;
  let trailing = 0;
  let watchdog = 0;
  let destroyed = false;

  const ready = () => {
    if (destroyed || phase === "ready") return;
    phase = "ready";
    clearTimeout(watchdog);
    el.classList.add("is-ready");
    el.classList.remove("is-loading");
    status.textContent = "";
    if (api) turn.hidden = false;
  };

  const failed = () => {
    if (destroyed || phase === "ready") return;
    phase = "failed";
    clearTimeout(watchdog);
    el.classList.remove("is-loading");
    el.classList.add("is-failed");
    status.textContent = "";
    status.append(h("a", { href: MODEL_CREDIT.url, target: "_blank", rel: "noopener nofollow" }, "Open the 3D model on Sketchfab"));
  };

  const place = (duration) => {
    if (!api || !base) return;
    const f = 1 - (1 - ZOOM_MIN) * zoom;
    try { api.setCameraLookAt(lerp3(base.position, base.target, f), base.target, duration); } catch { /* the viewer may be mid-load */ }
  };

  async function start() {
    if (phase !== "idle" || destroyed) return;
    phase = "loading";
    el.classList.add("is-loading");
    status.textContent = "Loading 3D model";
    // If the ready signal never arrives, show whatever the viewer has after 20 seconds.
    watchdog = setTimeout(() => { if (frame.src) ready(); else failed(); }, 20000);
    let Sketchfab;
    try {
      Sketchfab = await loadApi();
    } catch {
      failed();
      return;
    }
    if (destroyed) return;
    try {
      const client = new Sketchfab(API_VERSION, frame);
      client.init(MODEL_UID, {
        ...OPTIONS,
        success(viewer) {
          if (destroyed) return;
          api = viewer;
          viewer.start();
          viewer.addEventListener("viewerready", () => {
            if (destroyed) return;
            viewer.getCameraLookAt((error, camera) => {
              if (!error && camera?.position && camera?.target) base = { position: camera.position.slice(), target: camera.target.slice() };
              ready();
              if (base && zoom > 0) place(0.2);
            });
          });
        },
        error: failed,
      });
    } catch {
      failed();
    }
  }

  /** 0 = whole figure, 1 = closest. Sets the CSS zoom and, once the viewer is ready, moves its camera. */
  function setZoom(value) {
    zoom = value;
    inner.style.setProperty("--zoom", value.toFixed(3));
    if (!api || !base || live || phase !== "ready") return;
    if (Math.abs(value - sentZoom) < 0.004) return;
    const now = performance.now();
    const send = () => {
      trailing = 0;
      lastSent = performance.now();
      sentZoom = zoom;
      place(0.12);
    };
    if (now - lastSent >= 90) { clearTimeout(trailing); send(); }
    else if (!trailing) trailing = setTimeout(send, 100);
  }

  function setLive(on) {
    live = on;
    el.classList.toggle("is-live", on);
    turn.setAttribute("aria-pressed", String(on));
    turn.textContent = on ? "Back to scrolling" : "Drag to turn Nilou";
    if (!on) { sentZoom = -1; place(0.8); }
  }

  turn.addEventListener("click", () => setLive(!live));

  return {
    el,
    start,
    setZoom,
    setLive,
    get live() { return live; },
    get phase() { return phase; },
    destroy() {
      destroyed = true;
      clearTimeout(watchdog);
      clearTimeout(trailing);
      try { frame.src = "about:blank"; } catch { /* already gone */ }
      el.remove();
    },
  };
}
