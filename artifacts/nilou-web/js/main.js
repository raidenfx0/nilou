// Router + boot. Three screens: homepage (/), server picker (/dashboard), server settings (/dashboard/:id/:tab).
import { api, ApiError, setUnauthorizedHandler, toast } from "./lib.js";
import { startWater } from "./water.js";
import { renderLanding } from "./landing.js?v=2";
import { renderPicker, renderGuild } from "./app.js";

const root = document.getElementById("app");
const water = startWater(document.getElementById("water"));

const state = { bot: null, stats: null, me: null, view: null };

function loginUrl(next) {
  return `/auth/login?next=${encodeURIComponent(next || "/dashboard")}`;
}

setUnauthorizedHandler(() => {
  if (location.pathname.startsWith("/dashboard")) location.href = loginUrl(location.pathname);
});

async function loadShared() {
  const [bot, stats, me] = await Promise.allSettled([
    api("/api/public/bot"),
    api("/api/public/stats"),
    api("/api/me"),
  ]);
  state.bot = bot.status === "fulfilled" ? bot.value : null;
  state.stats = stats.status === "fulfilled" ? stats.value : null;
  state.me = me.status === "fulfilled" ? me.value : null;
  return { bot, stats, me };
}

function setMode(mode) {
  document.body.dataset.mode = mode;
  if (mode === "app") {
    water.setDim(0.5);
    water.setFps(20);
    water.setScroll(0.7);
    window.scrollTo(0, 0);
  } else {
    water.setDim(1);
    water.setFps(45);
  }
}

let renderToken = 0;
async function route() {
  const token = ++renderToken;
  state.view?.destroy?.();
  state.view = null;

  const path = location.pathname.replace(/\/+$/, "") || "/";
  const parts = path.split("/").filter(Boolean);

  if (parts[0] === "dashboard") {
    if (!state.me) await loadShared();
    if (token !== renderToken) return;
    if (!state.me) {
      location.replace(loginUrl(path));
      return;
    }
    setMode("app");
    if (parts[1] && /^\d{17,20}$/.test(parts[1])) {
      state.view = await renderGuild(root, { me: state.me, guildId: parts[1], tab: parts[2] || "overview", navigate, bot: state.bot });
    } else {
      state.view = await renderPicker(root, { me: state.me, bot: state.bot, navigate, refresh: refreshMe });
    }
    return;
  }

  setMode("landing");
  if (!state.bot && !state.stats) await loadShared();
  if (token !== renderToken) return;
  state.view = renderLanding(root, { bot: state.bot, stats: state.stats, user: state.me?.user || null, water });
}

async function refreshMe() {
  state.me = await api("/api/me?refresh=1");
  return state.me;
}

export function navigate(to, { replace = false } = {}) {
  if (to === location.pathname + location.search) return;
  history[replace ? "replaceState" : "pushState"]({}, "", to);
  route();
}

document.addEventListener("click", (event) => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target.closest?.("a[data-link]");
  if (!link) return;
  const url = new URL(link.href, location.origin);
  if (url.origin !== location.origin) return;
  event.preventDefault();
  navigate(url.pathname + url.search);
});
addEventListener("popstate", route);

// Keep the live numbers on the homepage fresh.
setInterval(async () => {
  if (document.hidden || document.body.dataset.mode !== "landing") return;
  try {
    state.stats = await api("/api/public/stats");
    state.view?.update?.({ stats: state.stats });
  } catch { /* ignore */ }
}, 30000);

// Result of a login attempt.
const params = new URLSearchParams(location.search);
if (params.has("login")) {
  const reason = params.get("login");
  const messages = {
    denied: ["Login cancelled", "You didn't approve the Discord login."],
    state: ["Login expired", "Start the login again from the button below."],
    failed: ["Couldn't log in", "Discord didn't accept the login. Try again in a moment."],
  };
  const [title, detail] = messages[reason] || messages.failed;
  setTimeout(() => toast(title, "bad", detail), 400);
  history.replaceState({}, "", location.pathname);
}

route().catch((error) => {
  console.error(error);
  root.textContent = "";
  const msg = error instanceof ApiError ? error.message : "Something went wrong loading the page.";
  toast("Couldn't load the page", "bad", msg);
});
