// The homepage: a scroll-driven fly-through of the Zubayr Theater.
// Five scenes sit one behind another in real 3D (CSS perspective). Scrolling moves the camera
// forward through them while Nilou's 3D model turns and zooms in its own window on top.
// On phones it falls back to a plain stack whose sections zoom in as they arrive. People who ask
// their device for reduced motion start on the plain stack too, with a button to switch 3D on.
import { h, clear, icon, fmtNumber } from "./lib.js";
import { createModel, MODEL_CREDIT } from "./model.js";

const LOGO = "/assets/logo.webp";
const POSTER = "/assets/nilou.jpg";

const SCENES = ["Stage", "What Nilou does", "Commands", "Dashboard", "Log in"];
const GAP = 1250;
const ROMAN = ["I", "II", "III", "IV", "V"];

const VIEW_KEY = "nilou-view"; // "on" or "off"; unset means follow the device
const readView = () => { try { return localStorage.getItem(VIEW_KEY); } catch { return null; } };
const writeView = (v) => { try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (t) => t * t * (3 - 2 * t);

// Where Nilou's window sits as the camera moves. `at` is the scene number (0 to 4). x and y are
// the window's centre in the 1440 x 860 stage, k is its size, ry its turn, o its opacity, and
// z how far the model's camera has zoomed in (0 = whole figure, 1 = closest).
const MODEL_KEYS = [
  { at: 0, x: 1030, y: 450, k: 0.8, ry: -9, o: 1, z: 0 },
  { at: 0.55, x: 800, y: 430, k: 1.14, ry: 0, o: 1, z: 1 },
  { at: 1, x: 720, y: 530, k: 0.7, ry: 0, o: 1, z: 0.3 },
  { at: 1.5, x: 720, y: 470, k: 1.2, ry: 0, o: 0, z: 0.6 },
  { at: 3.5, x: 1040, y: 470, k: 0.5, ry: -12, o: 0, z: 0 },
  { at: 4, x: 1040, y: 452, k: 0.84, ry: -8, o: 1, z: 0.65 },
];
const KEY_FIELDS = ["x", "y", "k", "ry", "o", "z"];

function modelAt(c) {
  const first = MODEL_KEYS[0];
  const last = MODEL_KEYS[MODEL_KEYS.length - 1];
  if (c <= first.at) return first;
  if (c >= last.at) return last;
  for (let i = 0; i < MODEL_KEYS.length - 1; i++) {
    const a = MODEL_KEYS[i];
    const b = MODEL_KEYS[i + 1];
    if (c > b.at) continue;
    const t = smooth((c - a.at) / (b.at - a.at));
    const out = {};
    for (const f of KEY_FIELDS) out[f] = a[f] + (b[f] - a[f]) * t;
    return out;
  }
  return last;
}

const FEATURES = [
  { icon: "shield", title: "Moderation", tone: "crimson", text: "Ban, kick, timeout, warn and purge, with a log channel that records every action.", cmds: ["/ban", "/warn", "/purge"] },
  { icon: "star", title: "Zubayr Theater economy", tone: "velvet", text: "Earn coins, theater credits and fame. Gamble, collect drops and climb the ranks.", cmds: ["/economy", "/gambling", "/collect"] },
  { icon: "hand", title: "Genshin tools", tone: "hydro", text: "Build cards from your in-game showcase, crit value maths and your best artifacts.", cmds: ["/build", "/profile", "/cv_calc"] },
  { icon: "bolt", title: "Music and Last.fm", tone: "gold", text: "Play from YouTube, Spotify or SoundCloud and scrobble what you listen to.", cmds: ["/music", "/nowplaying", "/fm"] },
  { icon: "ticket", title: "Tickets and ModMail", tone: "velvet", text: "Ticket panels with categories and transcripts, plus private ModMail threads.", cmds: ["/ticket", "/modmail"] },
  { icon: "users", title: "Community", tone: "crimson", text: "Welcome embeds, starboards, giveaways, counting channels and reaction roles.", cmds: ["/welcome", "/starboard", "/giveaway"] },
];

const TICKETS = [
  ["/build", "A build card from your in-game showcase", "Genshin"],
  ["/profile", "Your Genshin profile and Akasha rankings", "Genshin"],
  ["/cv_calc", "Crit value of any artifact", "Genshin"],
  ["/music", "Queue songs from YouTube, Spotify and more", "Music"],
  ["/fm", "Your Last.fm profile and recent tracks", "Music"],
  ["/ticket", "Support tickets with transcripts", "Support"],
  ["/warn", "Warn members and keep a record", "Moderation"],
  ["/giveaway", "Giveaways with entry requirements", "Community"],
  ["/economy", "Coins, theater credits and fame", "Economy"],
  ["/starboard", "Pin the best messages to a channel", "Community"],
];

const lyr = (cls, pos, ...children) =>
  h("div", {
    class: `lyr ${cls}`,
    style: Object.fromEntries(Object.entries(pos).map(([k, v]) => [`--${k}`, typeof v === "number" ? `${v}${k === "ry" || k === "rx" ? "deg" : "px"}` : v])),
  }, ...children);

function lotus() {
  // A lotus seen from above, laid on the stage floor with a single tilt. Every petal is flat:
  // tilting each petal in 3D makes them intersect, and the browser then has to slice every one.
  const rings = [
    { petals: 12, w: 150, hgt: 330, spin: 120, a: "#ff6b81", b: "#8f1d3a", o: 0.82 },
    { petals: 10, w: 132, hgt: 270, spin: 90, a: "#ff8fa0", b: "#b3263f", o: 0.86 },
    { petals: 8, w: 112, hgt: 205, spin: 70, a: "#ffd0a8", b: "#e9677b", o: 0.9 },
    { petals: 6, w: 86, hgt: 140, spin: 50, a: "#fff0c9", b: "#f2c77a", o: 0.95 },
  ];
  return h("div", { class: "lotus" },
    h("div", { class: "pool" }),
    ...[0, 1, 2].map((i) => h("span", { class: "ripple", style: { "--i": i } })),
    ...rings.map((r, ri) =>
      h("div", { class: "petal-ring", style: { "--spin": `${r.spin}s`, "--dir": ri % 2 ? "reverse" : "normal", "--o": r.o } },
        Array.from({ length: r.petals }, (_, i) =>
          h("span", {
            class: "petal",
            style: { "--a": `${(360 / r.petals) * i + (ri % 2 ? 180 / r.petals : 0)}deg`, "--pw": `${r.w}px`, "--ph": `${r.hgt}px`, "--c1": r.a, "--c2": r.b },
          })))),
    h("div", { class: "heart" }));
}

function wordmark() {
  return h("h1", { class: "wordmark fade" }, "Nilou");
}

// Features hang on either side of Nilou like a character menu: three on the left, three on the right.
function featureSide(f, i) {
  const left = i < 3;
  const row = i % 3;
  const bow = Math.abs(row - 1) * 34;
  const x = left ? 44 + bow : 1440 - 44 - 400 - bow;
  return lyr(`set set-${f.tone}`, { x, y: 214 + row * 206, w: 400, h: 190, z: row === 1 ? 40 : 0, ry: left ? 15 : -15 },
    h("div", { class: "set-face fade" },
      h("div", { class: "set-top" },
        h("span", { class: "set-icon" }, icon(f.icon)),
        h("h3", null, f.title)),
      h("p", null, f.text),
      h("div", { class: "chips" }, f.cmds.map((c) => h("code", null, c)))));
}

function ticket(t, i, total) {
  return h("div", { class: "ticket fade", style: { "--a": `${(360 / total) * i}deg` } },
    h("div", { class: "ticket-main" },
      h("strong", null, t[0]),
      h("span", null, t[1])),
    h("div", { class: "ticket-stub" }, h("span", null, t[2])));
}

function mockWindow() {
  const row = (label, on) => h("div", { class: "m-row" }, h("span", null, label), h("i", { class: on ? "on" : "" }));
  return h("div", { class: "mock fade", "aria-hidden": "true" },
    h("div", { class: "m-bar" }, h("b"), h("b"), h("b"), h("span", null, "Nilou / Logging")),
    h("div", { class: "m-body" },
      h("div", { class: "m-side" },
        ["Overview", "Welcome", "Logging", "Auto-responses", "Embeds", "Tickets"].map((n) => h("span", { class: n === "Logging" ? "act" : "" }, n))),
      h("div", { class: "m-main" },
        h("div", { class: "m-title" }, "Logging"),
        row("Log server activity", true),
        h("div", { class: "m-select" }, "# mod-log"),
        row("Message deleted", true), row("Member joined", true), row("Member banned", false),
        h("div", { class: "m-embed" }, h("b", null, "Welcome to the theater"), h("span", null, "Preview of the embed Nilou sends.")),
        h("div", { class: "m-save" }, "Save changes"))));
}

export function renderLanding(root, ctx) {
  const { bot, user, water } = ctx;
  let stats = ctx.stats;

  clear(root);
  const loginHref = "/auth/login?next=/dashboard";
  const discordIcon = () => icon("discord");

  /* ── nav ── */
  const scrollToScene = (i) => {
    const max = track.offsetHeight - innerHeight;
    if (flat) scenes[i].el.scrollIntoView({ behavior: "smooth" });
    else if (virt) { vp = i / (SCENES.length - 1); onScroll(); }
    else scrollTo({ top: (i / (SCENES.length - 1)) * max, behavior: "smooth" });
  };

  const viewBtn = h("button", { class: "btn btn-ghost btn-sm view-toggle", type: "button", onclick: () => { writeView(flat ? "on" : "off"); applyMode(); } });

  const nav = h("header", { class: "nav" },
    h("a", { class: "brand", href: "/", "data-link": true, "aria-label": "Nilou home" }, h("img", { src: LOGO, alt: "" }), h("span", null, "Nilou")),
    h("nav", { class: "nav-links", "aria-label": "Sections" },
      h("button", { class: "linklike", onclick: () => scrollToScene(1) }, "Features"),
      h("button", { class: "linklike", onclick: () => scrollToScene(2) }, "Commands"),
      h("button", { class: "linklike", onclick: () => scrollToScene(3) }, "Dashboard")),
    h("div", { class: "nav-actions" },
      viewBtn,
      bot?.inviteUrl ? h("a", { class: "btn btn-ghost btn-sm nav-invite", href: bot.inviteUrl, target: "_blank", rel: "noopener" }, "Add to server") : null,
      user
        ? h("a", { class: "btn btn-primary btn-sm", href: "/dashboard", "data-link": true },
          h("img", { class: "nav-avatar", src: user.avatarUrl, alt: "" }), "Open dashboard")
        : h("a", { class: "btn btn-primary btn-sm", href: loginHref }, discordIcon(), "Log in")));

  /* ── scene 0: stage ── */
  // Nilou's window lives in a fixed layer above the scenes, so it stays sharp while the scenes fly
  // past. On small screens it moves into the page itself (see mountModel).
  const modelRig = h("div", { class: "model-rig" });
  const modelLayer = h("div", { class: "model-layer" }, modelRig);
  const modelSlot = h("div", { class: "model-slot" });

  const statusLine = h("p", { class: "status" });
  const renderStatus = () => {
    statusLine.replaceChildren(
      h("i", { class: `dot ${stats?.status === "online" ? "on" : ""}` }),
      stats ? (stats.status === "online" ? `Online in ${fmtNumber(stats.guilds)} ${stats.guilds === 1 ? "server" : "servers"}` : "Offline right now") : "Checking status");
  };
  renderStatus();

  const hero = h("section", { class: "scene", "aria-label": SCENES[0] },
    h("div", { class: "rig" },
      lyr("lotus-wrap", { x: 630, y: 440, w: 800, h: 640, z: -30 }, lotus()),
      lyr("model-slot-lyr", { x: 0, y: 0, w: 0, z: 0 }, modelSlot),
      lyr("hero-copy", { x: 110, y: 250, w: 640, z: 40 },
        wordmark(),
        h("p", { class: "lede fade" }, "A Genshin Impact Discord bot for moderation, music, tickets, economy and build cards."),
        h("div", { class: "cta fade" },
          user
            ? h("a", { class: "btn btn-primary", href: "/dashboard", "data-link": true }, "Open dashboard")
            : h("a", { class: "btn btn-primary", href: loginHref }, discordIcon(), "Log in with Discord"),
          bot?.inviteUrl ? h("a", { class: "btn btn-ghost", href: bot.inviteUrl, target: "_blank", rel: "noopener" }, "Add Nilou to a server") : null),
        h("div", { class: "fade" }, statusLine))));

  /* ── scene 1: flats ── */
  const features = h("section", { class: "scene", "aria-label": SCENES[1] },
    h("div", { class: "rig" },
      lyr("head fade", { x: 0, y: 98, w: 1440, z: 60 }, h("h2", null, "What Nilou does"), h("p", null, "Switch on what your server needs. Every part is configured from the dashboard.")),
      ...FEATURES.map(featureSide)));

  /* ── scene 2: ticket ring ── */
  const ringEl = h("div", { class: "ring" }, TICKETS.map((t, i) => ticket(t, i, TICKETS.length)));
  const commandsCount = stats?.commands ? `${stats.commands} slash commands` : "Slash commands";
  const commands = h("section", { class: "scene", "aria-label": SCENES[2] },
    h("div", { class: "rig" },
      lyr("head fade", { x: 0, y: 112, w: 1440, z: 40 }, h("h2", null, "Commands for every part of your server"), h("p", null, `${commandsCount}. A few of them:`)),
      lyr("ring-wrap", { x: 720, y: 530, w: 0, z: -830 }, ringEl)));

  /* ── scene 3: dashboard ── */
  const numbers = {};
  const statTile = (key, label) => {
    const num = h("strong", null, "0");
    numbers[key] = num;
    return h("div", { class: "stat" }, num, h("span", null, label));
  };
  const dash = h("section", { class: "scene", "aria-label": SCENES[3] },
    h("div", { class: "rig" },
      lyr("dash-copy fade", { x: 96, y: 170, w: 560, z: 50 },
        h("h2", null, "Run your server from the browser"),
        h("p", null, "Log in with Discord and pick a server. Only servers where you have the Manage Server permission are listed, and Nilou checks that again on every change."),
        h("ul", { class: "ticks" }, ["Welcome embeds and logging", "Auto-responses and embed sender", "Tickets, ModMail and boost thank-yous", "Warnings and server activity"].map((t) => h("li", null, icon("check"), t))),
        h("div", { class: "stats" },
          statTile("guilds", "Servers"), statTile("members", "Members"), statTile("commands", "Commands"), statTile("ping", "Latency (ms)"))),
      lyr("mock-wrap", { x: 680, y: 150, w: 610, h: 540, z: 40, ry: -14, rx: 5 }, mockWindow())));

  /* ── scene 4: log in ── */
  const finale = h("section", { class: "scene", "aria-label": SCENES[4] },
    h("div", { class: "rig" },
      lyr("halo", { x: 1040, y: 640, w: 0, z: -420, rx: 66 },
        [0, 1, 2, 3].map((i) => h("span", { class: "halo-ring fade", style: { "--i": i } }))),
      lyr("finale-copy fade", { x: 96, y: 250, w: 700, z: 60 },
        h("h2", null, "Ready when you are"),
        h("p", null, user ? "You're logged in. Pick a server and start setting it up." : "Log in with Discord, choose your server and start setting it up."),
        h("div", { class: "cta" },
          user
            ? h("a", { class: "btn btn-primary", href: "/dashboard", "data-link": true }, "Open dashboard")
            : h("a", { class: "btn btn-primary", href: loginHref }, discordIcon(), "Log in with Discord"),
          bot?.inviteUrl ? h("a", { class: "btn btn-ghost", href: bot.inviteUrl, target: "_blank", rel: "noopener" }, "Add Nilou to a server") : null)),
      lyr("fine fade", { x: 0, y: 790, w: 1440, z: 20 },
        h("p", null,
          "Nilou is a fan-made bot. Genshin Impact and its characters and artwork belong to HoYoverse. 3D model: ",
          h("a", { href: MODEL_CREDIT.url, target: "_blank", rel: "noopener nofollow" }, MODEL_CREDIT.title),
          " by ",
          h("a", { href: MODEL_CREDIT.authorUrl, target: "_blank", rel: "noopener nofollow" }, MODEL_CREDIT.author),
          " on Sketchfab."))));

  const sceneEls = [hero, features, commands, dash, finale];
  const scenes = sceneEls.map((el) => ({ el, rig: el.querySelector(".rig") }));

  const curtainL = h("div", { class: "curtain left" });
  const curtainR = h("div", { class: "curtain right" });
  const track = h("div", { class: "track" });
  const world = h("div", { class: "world" }, ...sceneEls);
  const stage = h("div", { class: "stage" }, curtainL, curtainR, h("div", { class: "spot" }), world, modelLayer);
  const hint = h("div", { class: "hint", "aria-hidden": "true" }, h("span"), "Scroll");
  const rail = h("nav", { class: "rail", "aria-label": "Jump to scene" },
    SCENES.map((name, i) => h("button", { class: "rail-dot", "aria-label": name, title: name, onclick: () => scrollToScene(i) }, ROMAN[i])));

  const landing = h("div", { class: "landing" }, nav, track, stage, rail, hint);
  root.append(landing);

  /* ── engine ── */
  const narrowMq = matchMedia("(max-width: 760px)");
  const calmMq = matchMedia("(prefers-reduced-motion: reduce)");
  const wantsFlat = () => narrowMq.matches || (readView() === "off") || (readView() !== "on" && calmMq.matches);
  let flat = wantsFlat();
  let flatDirty = true;
  let target = 0;
  let cur = 0;
  let mx = 0, my = 0, tmx = 0, tmy = 0;
  let curtain = 0;
  let raf = 0;
  let counted = false;
  let lastNow = performance.now();
  const t0 = lastNow;

  // Normally the page's own scrollbar drives the camera. Some hosts (an embedded preview, say)
  // scroll the page around this one, so the scroll position never changes. When a wheel turn
  // does nothing, switch to "virtual" scrolling: the wheel, arrow keys and touch drive the camera.
  let virt = false;
  let vp = 0;
  const WHEEL_RANGE = 4.6; // screens of wheel travel for the whole fly-through
  const virtualScroll = (delta) => { vp = clamp(vp + delta / (innerHeight * WHEEL_RANGE)); onScroll(); };
  const onVirtualWheel = (e) => { if (!flat) { e.preventDefault(); virtualScroll(e.deltaY); } };
  const onVirtualKey = (e) => {
    if (flat || e.target?.closest?.("input, textarea, select, button, a")) return;
    const step = { ArrowDown: 160, PageDown: innerHeight * 0.8, " ": e.shiftKey ? -innerHeight * 0.8 : innerHeight * 0.8, ArrowUp: -160, PageUp: -innerHeight * 0.8, Home: -1e6, End: 1e6 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    virtualScroll(step);
  };
  let touchY = null;
  const onTouchStart = (e) => { touchY = e.touches[0]?.clientY ?? null; };
  const onTouchMove = (e) => {
    if (flat || touchY === null) return;
    const y = e.touches[0].clientY;
    virtualScroll((touchY - y) * 1.6);
    touchY = y;
  };
  const enterVirtual = () => {
    virt = true;
    track.style.height = "0px";
    removeEventListener("wheel", detectStuck);
    addEventListener("wheel", onVirtualWheel, { passive: false });
    addEventListener("keydown", onVirtualKey);
    addEventListener("touchstart", onTouchStart, { passive: true });
    addEventListener("touchmove", onTouchMove, { passive: true });
    onScroll();
  };
  // The browser can apply a scroll before this page hears about the wheel turn, so "did the position
  // change since the wheel event" is not enough. Only a page that has not scrolled at all around
  // the wheel turn counts as stuck.
  let scrolledAt = 0;
  const markScroll = () => { scrolledAt = performance.now(); };
  const detectStuck = (e) => {
    if (flat || virt || !e.deltaY) return;
    const before = scrollY;
    const at = performance.now();
    const max = track.offsetHeight - innerHeight;
    if (e.deltaY > 0 ? before >= max - 2 : before <= 2) return; // already at an end
    setTimeout(() => {
      if (virt || flat || scrolledAt > at - 400 || Math.abs(scrollY - before) >= 1) return;
      vp = clamp(before / Math.max(1, max));
      enterVirtual();
    }, 600);
  };

  let model = null;
  const mountModel = () => {
    model?.destroy();
    const mine = createModel({ poster: POSTER });
    model = mine;
    if (flat) {
      const load = h("button", { class: "btn btn-ghost btn-sm portal-load", type: "button" }, "View in 3D");
      load.addEventListener("click", () => { load.remove(); mine.start(); mine.setLive(true); });
      modelSlot.replaceChildren(mine.el, load);
    } else {
      modelRig.replaceChildren(mine.el);
      setTimeout(() => { if (model === mine) mine.start(); }, 700);
    }
  };

  const applyMode = () => {
    const was = flat;
    flat = wantsFlat();
    if (flat) virt = false;
    viewBtn.textContent = flat ? "Turn on 3D scroll" : "Simple view";
    landing.classList.toggle("is-flat", flat);
    track.style.height = flat || virt ? "0px" : `${SCENES.length * 115}vh`;
    for (const s of scenes) {
      s.el.style.transform = "";
      s.el.style.visibility = "";
      s.el.style.pointerEvents = "";
      s.el.style.removeProperty("--o");
      s.el.style.removeProperty("--fz");
      s.el.style.opacity = "";
      s.rig.style.transform = "";
    }
    if (!model || was !== flat) mountModel();
    onScroll();
  };

  const onScroll = () => {
    const max = Math.max(1, track.offsetHeight - innerHeight);
    const p = flat ? 0 : virt ? vp : clamp(scrollY / max);
    target = p * (SCENES.length - 1);
    water?.setScroll(p);
    flatDirty = true;
    hint.classList.toggle("gone", virt ? vp > 0.01 : scrollY > 40);
    const near = Math.round(flat ? 0 : target);
    rail.querySelectorAll(".rail-dot").forEach((b, i) => b.classList.toggle("on", i === near));
  };

  const onMove = (e) => {
    tmx = (e.clientX / innerWidth - 0.5) * 2;
    tmy = (e.clientY / innerHeight - 0.5) * 2;
  };

  const countUp = () => {
    if (counted || !stats) return;
    counted = true;
    const goals = { guilds: stats.guilds, members: stats.members, commands: stats.commands, ping: stats.ping };
    const start = performance.now();
    const step = (now) => {
      const k = smooth(clamp((now - start) / 1400));
      for (const [key, value] of Object.entries(goals)) numbers[key].textContent = fmtNumber(Math.round(value * k));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  // Plain-stack mode: each section grows to full size and fades in as it scrolls into view.
  function flatZoom() {
    flatDirty = false;
    for (const { el } of scenes) {
      const e = smooth(clamp(1 - (el.getBoundingClientRect().top - innerHeight * 0.12) / (innerHeight * 0.7)));
      el.style.setProperty("--fz", (0.88 + 0.12 * e).toFixed(3));
      el.style.opacity = (0.2 + 0.8 * e).toFixed(3);
    }
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    // Frame-rate independent smoothing: the same feel at 60fps and at 10fps.
    const dt = Math.min(0.25, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    const k = (rate) => 1 - Math.exp(-rate * dt);

    // Curtain rise: closed -> tied back over ~2s, then scroll pushes them off screen.
    const rise = smooth(clamp((now - t0 - 350) / 2000));
    curtain += (rise - curtain) * k(12);
    const push = flat ? 1 : smooth(clamp(cur / 0.55));
    const open = flat ? 0 : curtain * 45 + push * 12;
    curtainL.style.transform = `translate3d(${-open}vw,0,0)`;
    curtainR.style.transform = `translate3d(${open}vw,0,0)`;

    if (flat) {
      if (flatDirty) flatZoom();
      return;
    }

    cur += (target - cur) * k(5.5);
    if (Math.abs(target - cur) < 0.0004) cur = target;
    mx += (tmx - mx) * k(3.5);
    my += (tmy - my) * k(3.5);

    const s = clamp(Math.min(innerWidth / 1440, innerHeight / 860), 0.35, 1.3);
    const sec = (now - t0) / 1000;

    scenes.forEach((scene, i) => {
      const d = cur - i;
      let o = d < 0 ? clamp(1 + d / 0.8) : clamp(1 - d / 0.4);
      o = smooth(o);
      const el = scene.el;
      el.style.transform = `translate3d(0,0,${(d * GAP).toFixed(1)}px)`;
      el.style.setProperty("--o", o.toFixed(3));
      el.style.visibility = o < 0.01 ? "hidden" : "visible";
      el.style.pointerEvents = o > 0.6 ? "auto" : "none";
      if (o < 0.01) return;
      const base = i === 0 ? -7 : 0;
      scene.rig.style.transform = `translate(-50%,-50%) scale(${s.toFixed(4)}) rotateX(${(-my * 3).toFixed(2)}deg) rotateY(${(mx * 5 + base).toFixed(2)}deg)`;
    });

    // Nilou's window follows the camera along its own path, and her camera zooms with it.
    if (model) {
      const m = modelAt(cur);
      const o = m.o * clamp((curtain - 0.25) / 0.5);
      const w = model.el;
      w.style.opacity = o.toFixed(3);
      w.style.visibility = o < 0.01 ? "hidden" : "visible";
      w.style.transform = `translate(${(m.x - 320).toFixed(1)}px, ${(m.y - 410 + Math.sin(sec * 1.1) * 5).toFixed(1)}px) rotateY(${(m.ry + mx * 4).toFixed(2)}deg) rotateX(${(-my * 2.5).toFixed(2)}deg) scale(${m.k.toFixed(4)})`;
      modelRig.style.transform = `translate(-50%,-50%) scale(${s.toFixed(4)})`;
      model.setZoom(m.z);
    }

    // Ticket ring turns with the camera and drifts slowly on its own.
    ringEl.style.transform = `rotateX(-9deg) rotateY(${(-(cur - 2) * 150 + sec * 3).toFixed(2)}deg)`;
    if (cur > 2.55 && !counted) countUp();
  }

  const onResize = () => { flatDirty = true; onScroll(); };
  const unwatchMq = () => { narrowMq.removeEventListener("change", applyMode); calmMq.removeEventListener("change", applyMode); };
  narrowMq.addEventListener("change", applyMode);
  calmMq.addEventListener("change", applyMode);
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("scroll", markScroll, { passive: true });
  addEventListener("wheel", detectStuck, { passive: true });
  addEventListener("resize", onResize);
  addEventListener("pointermove", onMove, { passive: true });

  // Flat mode has no camera, so count when the stats scroll into view instead.
  const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) countUp(); }, { threshold: 0.4 });
  io.observe(dash);

  applyMode();
  raf = requestAnimationFrame(frame);
  water?.setDim(1);
  water?.setFps(45);

  return {
    update(next) {
      if (next.stats) {
        stats = next.stats;
        renderStatus();
        if (counted) for (const [key, value] of Object.entries({ guilds: stats.guilds, members: stats.members, commands: stats.commands, ping: stats.ping })) numbers[key].textContent = fmtNumber(value);
      }
    },
    destroy() {
      cancelAnimationFrame(raf);
      removeEventListener("scroll", onScroll);
      removeEventListener("scroll", markScroll);
      removeEventListener("wheel", detectStuck);
      removeEventListener("wheel", onVirtualWheel);
      removeEventListener("keydown", onVirtualKey);
      removeEventListener("touchstart", onTouchStart);
      removeEventListener("touchmove", onTouchMove);
      removeEventListener("resize", onResize);
      model?.destroy();
      model = null;
      removeEventListener("pointermove", onMove);
      unwatchMq();
      io.disconnect();
      water?.setScroll(0);
    },
  };
}

