// Run with:  node --test artifacts/discord-bot/test/motm.ui.test.mjs
// Runs the dashboard tab in jsdom against a fake API. Needs the optional dev dependency `jsdom`
// (npm i -D jsdom); the whole file is skipped when it isn't installed.
import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";

let JSDOM = null;
try { ({ JSDOM } = await import("jsdom")); } catch { /* skipped below */ }
const opts = { skip: JSDOM ? false : "install jsdom to run the dashboard UI tests" };

const H = 3_600_000;
const XSS = '<img src=x onerror="window.__pwned=1">';
let calls, motmTab, lib, routes;

const days = (month, f = () => ({})) => Array.from({ length: 30 }, (_, i) => ({ day: `${month}-${String(i + 1).padStart(2, "0")}`, messages: 0, voiceMs: 0, members: 0, ...f(i) }));
const person = (id, name, extra = {}) => ({ id, name, avatarUrl: null, inServer: true, ...extra });

const fixtures = () => ({
  overview: { month: "2026-11", months: ["2026-11", "2026-10"], totals: { messages: 520, voiceMs: 5 * H, activeMembers: 4 },
    daily: days("2026-11", (i) => (i === 4 ? { messages: 300, voiceMs: 2 * H, members: 3 } : {})),
    textChannels: [{ id: "c1", name: "general", kind: "text", messages: 400, voiceMs: 0 }],
    voiceChannels: [{ id: "v1", name: "Lounge", kind: "voice", messages: 0, voiceMs: 5 * H }] },
  leaderboard: { month: "2026-11", totalActive: 130, shown: 4, rows: [
    { ...person("1", "Alice"), rank: 1, ignored: null, messages: 400, voiceMs: 3 * H, textPoints: 500, voicePoints: 30, points: 530 },
    { ...person("2", "Bob"), rank: 2, ignored: null, messages: 100, voiceMs: 0, textPoints: 250, voicePoints: 0, points: 250 },
    { ...person("3", XSS), rank: 3, ignored: null, messages: 25, voiceMs: 0, textPoints: 125, voicePoints: 0, points: 125 },
    { ...person("4", "Carol"), rank: null, ignored: "blacklisted", messages: 10_000, voiceMs: 0, textPoints: 2500, voicePoints: 0, points: 2500 },
  ] },
  user: { month: "2026-11", user: person("1", "Alice"), points: { total: 530, text: 500, voice: 30 }, messages: 400, voiceMs: 3 * H, rank: 1, ignored: null,
    daily: days("2026-11", (i) => (i === 1 ? { messages: 400, voiceMs: 3 * H } : {})),
    channels: [{ id: "c1", name: "general", kind: "text", messages: 400, voiceMs: 0 }, { id: "v1", name: "Lounge", kind: "voice", messages: 0, voiceMs: 3 * H }],
    wins: [{ month: "2026-10", points: 480.5, kind: "auto" }] },
  history: { history: [
    { id: 2, month: "2026-11", userId: "1", points: 530, messages: 400, voiceMs: 3 * H, kind: "auto", awardedAt: "2026-12-01T00:00:20.000Z", user: person("1", "Alice") },
    { id: 1, month: "2026-10", userId: "9", points: 100, messages: 16, voiceMs: 0, kind: "manual", awardedAt: "2026-11-01T00:00:20.000Z", user: person("9", "Unknown (0009)", { inServer: false }) },
  ] },
  config: { configured: true, config: { roleId: "r1", blacklistRoleId: "", channelId: "ch1", enabled: true, lastAwardedMonth: "2026-10", currentWinnerId: null },
    problems: ["I can't manage **Champion**. Give me the Manage Roles permission."], formula: { textWeight: 25, voiceWeight: 10 },
    currentMonth: "2026-11", nextAwardAt: "2026-12-01T00:00:00.000Z" },
});

before(async () => {
  if (!JSDOM) return;
  const dom = new JSDOM('<!doctype html><body><div id="toasts"></div><div id="root"></div></body>', { url: "https://dash.test/", runScripts: "outside-only" });
  for (const k of ["window", "document", "Node", "HTMLElement", "DOMParser"]) Object.defineProperty(globalThis, k, { value: dom.window[k] ?? dom.window, configurable: true, writable: true });
  globalThis.window = dom.window;
  globalThis.fetch = async (path, init = {}) => {
    const url = new URL(path, "https://dash.test");
    calls.push({ path: url.pathname.replace(/^\/api\/guild\/\d+/, "") + url.search, method: init.method || "GET", body: init.body && JSON.parse(init.body) });
    const hit = routes(url, init);
    return { ok: hit.status ? hit.status < 400 : true, status: hit.status ?? 200, json: async () => hit.body };
  };
  lib = await import("../../nilou-web/js/lib.js");
  ({ motmTab } = await import("../../nilou-web/js/motm.js"));
});

beforeEach(() => {
  if (!JSDOM) return;
  calls = [];
  const f = fixtures();
  routes = (url) => {
    if (url.pathname.endsWith("/motm/overview")) return { body: { ...f.overview, month: url.searchParams.get("month") || f.overview.month } };
    if (url.pathname.endsWith("/motm/leaderboard")) return { body: f.leaderboard };
    if (/\/motm\/user\/\d+$/.test(url.pathname)) return { body: f.user };
    if (url.pathname.endsWith("/motm/history")) return { body: f.history };
    if (url.pathname.endsWith("/motm/config") && !calls.at(-1).body) return { body: f.config };
    if (url.pathname.endsWith("/motm/config")) return { body: { ok: true, ...f.config } };
    return { status: 404, body: { error: "nope" } };
  };
  document.getElementById("toasts").replaceChildren();
});

// Stand-ins for app.js's form helpers (same contracts: they build DOM and call back on change).
function makeUi() {
  const { h, ApiError, toast } = lib;
  return {
    card: (title, ...body) => h("section", { class: "panel" }, title ? h("h3", null, title) : null, ...body),
    field: (label, control) => h("div", { class: "field" }, h("label", null, label), control),
    empty: (title, text) => h("div", { class: "empty" }, h("b", null, title), text ? h("p", null, text) : null),
    toggle: (label, checked, onChange) => h("label", { class: "switch" }, h("input", { type: "checkbox", checked: Boolean(checked), onchange: (e) => onChange?.(e.target.checked) }), h("span", null, label)),
    roleSelect: (guild, value, onChange, placeholder = "Choose a role") => {
      const el = h("select", { onchange: (e) => onChange?.(e.target.value) }, h("option", { value: "" }, placeholder), guild.roles.map((r) => h("option", { value: r.id }, r.name)));
      el.value = value ?? ""; return el;
    },
    channelSelect: (guild, value, onChange) => {
      const el = h("select", { onchange: (e) => onChange?.(e.target.value) }, h("option", { value: "" }, "Choose"), guild.channels.map((c) => h("option", { value: c.id }, c.name)));
      el.value = value ?? ""; return el;
    },
    saveBar: (label, onSave) => {
      const btn = h("button", { class: "btn btn-primary", type: "button" }, label);
      btn.addEventListener("click", async () => { try { await onSave(); } catch (e) { toast("Couldn't save", "bad", e instanceof ApiError ? e.message : "Something went wrong."); } });
      return h("div", { class: "savebar" }, btn);
    },
  };
}

const ctx = () => ({ base: "/api/guild/100000000000000002", guild: { roles: [{ id: "r1", name: "Champion" }, { id: "r2", name: "Ignored" }], channels: [{ id: "ch1", name: "announcements" }, { id: "ch2", name: "general" }] } });
const settle = () => new Promise((r) => setTimeout(r, 30));
async function mount() {
  const main = document.createElement("main");
  document.body.append(main);
  await motmTab(main, ctx(), makeUi());
  await settle();
  return main;
}
const text = (el) => el.textContent.replace(/\s+/g, " ").trim();

// ─── tests ──────────────────────────────────────────────────────────────────

test("opens on the leaderboard for the newest month, with the month picker and four views", opts, async () => {
  const main = await mount();
  assert.deepEqual([...main.querySelectorAll(".pill")].map((p) => p.textContent), ["Leaderboard", "Server stats", "Winners", "Settings"]);
  assert.equal(main.querySelector(".pill.on").textContent, "Leaderboard");
  assert.deepEqual([...main.querySelectorAll(".motm-month option")].map((o) => o.textContent), ["November 2026", "October 2026"]);
  assert.equal(calls[0].path, "/motm/overview");
  assert.equal(calls[1].path, "/motm/leaderboard?month=2026-11");
});

test("leaderboard: medals, formatted points, ignored members dimmed with a reason, and the 'top N of M' note", opts, async () => {
  const main = await mount();
  const rows = [...main.querySelectorAll(".lb-row")];
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.slice(0, 3).map((r) => r.querySelector(".lb-rank").textContent), ["🥇", "🥈", "🥉"]);
  assert.equal(text(rows[0].querySelector(".lb-pts b")), "530.00");
  assert.match(text(rows[0].querySelector(".lb-pts small")), /chat 500\.00 \+ voice 30\.00/);
  assert.match(text(rows[0]), /💬 400 · 🎙️ 3h 0m/);
  assert.ok(rows[3].classList.contains("ignored"));
  assert.equal(rows[3].querySelector(".badge").textContent, "Blacklisted");
  assert.equal(rows[3].querySelector(".lb-rank").textContent, "–");
  assert.match(text(main), /Showing the top 4 of 130 active members/);
});

test("member names are rendered as text, never as HTML", opts, async () => {
  const main = await mount();
  const name = main.querySelectorAll(".lb-row")[2].querySelector(".lb-who b");
  assert.equal(name.textContent, XSS);
  assert.equal(main.querySelectorAll(".lb-who img").length, 0);
  assert.equal(globalThis.window.__pwned, undefined);
});

test("search filters the list, and 'Show ignored members' hides the dimmed ones", opts, async () => {
  const main = await mount();
  const search = main.querySelector('input[type="search"]');
  search.value = "ali"; search.dispatchEvent(new window.Event("input"));
  assert.deepEqual([...main.querySelectorAll(".lb-who b")].map((b) => b.textContent), ["Alice"]);
  search.value = "zzz"; search.dispatchEvent(new window.Event("input"));
  assert.match(text(main.querySelector(".lb-item, .empty")), /No members match/);
  search.value = ""; search.dispatchEvent(new window.Event("input"));
  const box = main.querySelector('.lb-tools input[type="checkbox"]');
  box.checked = false; box.dispatchEvent(new window.Event("change"));
  assert.equal(main.querySelectorAll(".lb-row").length, 3);
  assert.equal(main.querySelectorAll(".lb-row.ignored").length, 0);
});

test("clicking a member loads their detail once: two charts, channels, and past wins", opts, async () => {
  const main = await mount();
  const row = main.querySelectorAll(".lb-row")[0];
  const detail = row.nextElementSibling;
  assert.equal(detail.hidden, true);
  row.click(); await settle();
  assert.equal(detail.hidden, false);
  assert.equal(row.getAttribute("aria-expanded"), "true");
  assert.equal(detail.querySelectorAll(".chart").length, 2);
  assert.equal(detail.querySelectorAll(".chart")[0].querySelectorAll(".bar").length, 30);
  assert.match(text(detail), /Won: October 2026/);
  assert.match(text(detail), /# general.*400 msgs/);
  assert.match(text(detail), /🔊 Lounge.*3h 0m/);
  row.click(); await settle();
  assert.equal(detail.hidden, true);
  row.click(); await settle();
  assert.equal(calls.filter((c) => c.path.startsWith("/motm/user/")).length, 1, "detail is cached after the first load");
});

test("switching month reloads with that month", opts, async () => {
  const main = await mount();
  const sel = main.querySelector(".motm-month select");
  sel.value = "2026-10"; sel.dispatchEvent(new window.Event("change")); await settle();
  assert.equal(calls.at(-1).path, "/motm/leaderboard?month=2026-10");
});

test("server stats: totals, three daily charts, and top text/voice channels", opts, async () => {
  const main = await mount();
  [...main.querySelectorAll(".pill")].find((p) => p.textContent === "Server stats").click(); await settle();
  assert.deepEqual([...main.querySelectorAll(".tile strong")].map((s) => s.textContent), ["520", "5h", "4", "520"]);
  assert.equal(main.querySelectorAll(".chart").length, 3);
  assert.equal(main.querySelectorAll(".chart")[0].querySelectorAll(".bar").length, 30);
  assert.equal(main.querySelectorAll(".chart")[0].querySelector(".bars-axis").textContent, "130");
  assert.match(text(main), /# general.*400 msgs/);
  assert.match(text(main), /🔊 Lounge.*5h 0m/);
});

test("winners: newest first, with an 'Early award' badge on manual awards", opts, async () => {
  const main = await mount();
  [...main.querySelectorAll(".pill")].find((p) => p.textContent === "Winners").click(); await settle();
  const rows = [...main.querySelectorAll(".row")];
  assert.equal(rows.length, 2);
  assert.match(text(rows[0]), /Alice.*November 2026 · 530\.00 points/);
  assert.equal(rows[0].querySelector(".badge"), null);
  assert.equal(rows[1].querySelector(".badge").textContent, "Early award");
  assert.equal(main.querySelector(".motm-month").hidden, true, "no month picker for winners");
});

test("winners: friendly empty state", opts, async () => {
  const f = fixtures(); const base = routes;
  routes = (url, init) => (url.pathname.endsWith("/motm/history") ? { body: { history: [] } } : base(url, init));
  const main = await mount();
  [...main.querySelectorAll(".pill")].find((p) => p.textContent === "Winners").click(); await settle();
  assert.match(text(main), /No winners yet/);
});

test("settings: shows status, the next award, the fixable problems (without markdown) and the formula", opts, async () => {
  const main = await mount();
  [...main.querySelectorAll(".pill")].find((p) => p.textContent === "Settings").click(); await settle();
  const t = text(main);
  assert.match(t, /Active/);
  assert.match(t, /Next award:.*2026.*UTC/);
  assert.match(t, /I can't manage Champion\./);
  assert.ok(!t.includes("**"));
  assert.match(t, /√messages × 25/);
  assert.match(t, /hours × 10/);
  const [role, blacklist, channel] = main.querySelectorAll(".field select");
  assert.deepEqual([role.value, blacklist.value, channel.value], ["r1", "", "ch1"]);
});

test("settings: saving posts the chosen role, optional blacklist, channel and status, then reloads", opts, async () => {
  const main = await mount();
  [...main.querySelectorAll(".pill")].find((p) => p.textContent === "Settings").click(); await settle();
  const [, blacklist, channel] = main.querySelectorAll(".field select");
  blacklist.value = "r2"; blacklist.dispatchEvent(new window.Event("change"));
  channel.value = "ch2"; channel.dispatchEvent(new window.Event("change"));
  const sw = main.querySelector('.switch input'); sw.checked = false; sw.dispatchEvent(new window.Event("change"));
  main.querySelector(".savebar button").click(); await settle();
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post.path, "/motm/config");
  assert.deepEqual(post.body, { roleId: "r1", blacklistRoleId: "r2", channelId: "ch2", enabled: false });
  assert.match(text(document.getElementById("toasts")), /Member of the Month saved/);
  assert.equal(calls.at(-1).path, "/motm/config", "settings re-read after saving");
});

test("settings: an empty blacklist is sent as null; missing role/channel are caught before any request", opts, async () => {
  const main = await mount();
  [...main.querySelectorAll(".pill")].find((p) => p.textContent === "Settings").click(); await settle();
  main.querySelector(".savebar button").click(); await settle();
  assert.equal(calls.find((c) => c.method === "POST").body.blacklistRoleId, null);

  calls.length = 0;
  const [role] = main.querySelectorAll(".field select");
  role.value = ""; role.dispatchEvent(new window.Event("change"));
  main.querySelector(".savebar button").click(); await settle();
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  assert.match(text(document.getElementById("toasts")), /Choose the winner role first/);
});

test("a failing API shows a readable message instead of a blank page", opts, async () => {
  routes = () => ({ status: 403, body: { error: "You need the Manage Server permission there." } });
  const main = document.createElement("main"); document.body.append(main);
  await motmTab(main, ctx(), makeUi()); await settle();
  assert.match(text(main), /Couldn't load this.*Manage Server/);
});
