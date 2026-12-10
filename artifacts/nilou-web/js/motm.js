// "Member of the Month" dashboard tab: leaderboard, server stats, winners and settings.
// Everything user-controlled (names, channel names) is rendered through text nodes via h(), never innerHTML.
import { api, ApiError, h, clear, toast, fmtNumber } from "./lib.js";

const pts = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPts = (n) => pts.format(Math.round((n || 0) * 100) / 100);
const fmtCount = (n) => new Intl.NumberFormat("en").format(Math.round(n || 0));
const fmtHours = (ms) => `${new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format((ms || 0) / 3_600_000)}h`;
function fmtDur(ms) {
  const mins = Math.floor(Math.max(0, ms || 0) / 60_000);
  const hrs = Math.floor(mins / 60);
  return hrs > 0 ? `${hrs}h ${mins % 60}m` : `${mins}m`;
}
function monthLabel(key) {
  const [y, m] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
}
const IGNORED_LABEL = { blacklisted: "Blacklisted", left: "Left the server", bot: "Bot" };
const MEDAL = ["🥇", "🥈", "🥉"];

const VIEWS = [["leaderboard", "Leaderboard"], ["stats", "Server stats"], ["winners", "Winners"], ["settings", "Settings"]];

/* ───────── small pieces ───────── */

function avatar(p) {
  return p.avatarUrl
    ? h("img", { class: "avatar av-img", src: p.avatarUrl, alt: "", loading: "lazy", width: 38, height: 38 })
    : h("span", { class: "avatar" }, (p.name || "?").slice(0, 1).toUpperCase());
}

/** Vertical bars, one per item. Height is relative to the biggest value. */
function barChart(rows, { value, label, format, title }) {
  const max = Math.max(...rows.map(value), 0);
  const bars = rows.map((r) => {
    const v = value(r);
    const pct = max ? Math.max(v ? 5 : 0, Math.round((v / max) * 100)) : 0;
    return h("div", { class: `bar${v ? "" : " zero"}`, title: `${label(r)}: ${format(v)}`, style: { "--h": pct } });
  });
  return h("div", { class: "chart" },
    h("div", { class: "chart-head" }, h("b", null, title), h("span", null, max ? `peak ${format(max)}` : "no activity")),
    h("div", { class: "bars", role: "img", "aria-label": title }, bars),
    h("div", { class: "bars-axis" }, h("span", null, rows[0] ? Number(rows[0].day.slice(8)) : ""), h("span", null, rows.length ? Number(rows[rows.length - 1].day.slice(8)) : "")));
}

/** Horizontal bars for a ranked list (top channels). `label(row)` is the name, `display(row)` the figure shown at the end. */
function hbars(rows, { value, label, display }) {
  if (!rows.length) return null;
  const max = Math.max(...rows.map(value), 1);
  return h("div", { class: "hbars" }, rows.map((r) => h("div", { class: "hbar" },
    h("span", { class: "hbar-name" }, label(r)),
    h("div", { class: "hbar-track" }, h("i", { style: { "--w": Math.max(3, Math.round((value(r) / max) * 100)) } })),
    h("b", null, display(r)))));
}

/* ───────── tab ───────── */

export async function motmTab(main, ctx, ui) {
  const { card, field, roleSelect, channelSelect, toggle, saveBar, empty } = ui;
  const { base, guild } = ctx;
  const state = { view: "leaderboard", month: null, months: [], search: "", showIgnored: true };

  const body = h("div", { class: "motm-body" });
  const monthBox = h("div", { class: "motm-month" });
  const pills = h("div", { class: "pills", role: "tablist" });
  main.append(h("div", { class: "motm-top" }, pills, monthBox), body);

  const loading = (text = "Loading") => { clear(body); body.append(h("div", { class: "loading" }, text)); };
  const fail = (error) => { clear(body); body.append(empty("Couldn't load this", error.message)); };

  function drawPills() {
    clear(pills);
    for (const [key, label] of VIEWS) {
      pills.append(h("button", {
        class: `pill${state.view === key ? " on" : ""}`, type: "button", role: "tab", "aria-selected": state.view === key ? "true" : "false",
        onclick: () => { state.view = key; show(); },
      }, label));
    }
    // Winners and settings aren't tied to a month.
    monthBox.hidden = state.view === "winners" || state.view === "settings" || !state.months.length;
  }

  function drawMonths() {
    clear(monthBox);
    if (!state.months.length) return;
    const sel = h("select", { "aria-label": "Month", onchange: (e) => { state.month = e.target.value; show(); } },
      state.months.map((m) => h("option", { value: m }, monthLabel(m))));
    sel.value = state.month;
    monthBox.append(sel);
  }

  async function show() {
    drawPills();
    loading();
    try {
      if (state.view === "leaderboard") await leaderboard();
      else if (state.view === "stats") await stats();
      else if (state.view === "winners") await winners();
      else await settings();
    } catch (error) { fail(error); }
  }

  const monthQuery = () => `month=${encodeURIComponent(state.month)}`;

  /* ── leaderboard ── */

  async function leaderboard() {
    const data = await api(`${base}/motm/leaderboard?${monthQuery()}`);
    clear(body);
    const eligible = data.rows.filter((r) => !r.ignored);
    const list = h("div", { class: "rows" });

    const draw = () => {
      clear(list);
      const q = state.search.trim().toLowerCase();
      const rows = data.rows.filter((r) => (state.showIgnored || !r.ignored) && (!q || r.name.toLowerCase().includes(q)));
      if (!rows.length) list.append(empty(data.rows.length ? "No members match" : "No activity yet", data.rows.length ? "Try a different search." : "Points appear here once members chat or join voice."));
      for (const r of rows) list.append(memberRow(r));
    };

    function memberRow(r) {
      const detail = h("div", { class: "lb-detail", hidden: true });
      let loaded = false;
      const head = h("button", {
        class: `lb-row${r.ignored ? " ignored" : ""}`, type: "button", "aria-expanded": "false",
        onclick: async () => {
          detail.hidden = !detail.hidden;
          head.setAttribute("aria-expanded", String(!detail.hidden));
          if (detail.hidden || loaded) return;
          loaded = true;
          detail.append(h("div", { class: "loading" }, "Loading"));
          try { fillDetail(detail, await api(`${base}/motm/user/${r.id}?${monthQuery()}`)); }
          catch (error) { clear(detail); detail.append(empty("Couldn't load details", error.message)); loaded = false; }
        },
      },
        h("span", { class: "lb-rank" }, r.rank ? (MEDAL[r.rank - 1] ?? `#${r.rank}`) : "–"),
        avatar(r),
        h("span", { class: "lb-who" }, h("b", null, r.name), h("small", null, `💬 ${fmtCount(r.messages)} · 🎙️ ${fmtDur(r.voiceMs)}`)),
        r.ignored ? h("span", { class: "badge" }, IGNORED_LABEL[r.ignored] || r.ignored) : null,
        h("span", { class: "lb-pts" }, h("b", null, fmtPts(r.points)), h("small", null, `chat ${fmtPts(r.textPoints)} + voice ${fmtPts(r.voicePoints)}`)));
      return h("div", { class: "lb-item" }, head, detail);
    }

    const search = h("input", { type: "search", placeholder: "Search members", "aria-label": "Search members", oninput: (e) => { state.search = e.target.value; draw(); } });
    search.value = state.search;
    body.append(
      h("div", { class: "tiles" },
        h("div", { class: "tile" }, h("strong", null, fmtNumber(data.totalActive)), h("span", null, "Active members")),
        h("div", { class: "tile" }, h("strong", null, eligible[0] ? fmtPts(eligible[0].points) : "–"), h("span", null, eligible[0] ? `Leader: ${eligible[0].name}` : "Current leader")),
        h("div", { class: "tile" }, h("strong", null, data.rows.filter((r) => r.ignored).length), h("span", null, "Ignored in this list"))),
      card(null,
        h("div", { class: "lb-tools" }, search, toggle("Show ignored members", state.showIgnored, (v) => { state.showIgnored = v; draw(); })),
        list,
        data.totalActive > data.shown ? h("p", { class: "hint-text" }, `Showing the top ${data.shown} of ${fmtNumber(data.totalActive)} active members.`) : null,
        h("p", { class: "hint-text" }, "Points = √messages × 25 + voice hours × 10. Click a member for their daily activity and channels.")));
    draw();
  }

  function fillDetail(box, d) {
    clear(box);
    box.append(
      d.ignored ? h("p", { class: "hint-text" }, `This member is ignored (${(IGNORED_LABEL[d.ignored] || d.ignored).toLowerCase()}), so they can't win.`) : null,
      d.wins.length ? h("p", { class: "hint-text" }, `🏆 Won: ${d.wins.map((w) => monthLabel(w.month)).join(", ")}`) : null,
      h("div", { class: "charts" },
        barChart(d.daily, { value: (x) => x.messages, label: (x) => x.day, format: fmtCount, title: "Messages per day" }),
        barChart(d.daily, { value: (x) => x.voiceMs, label: (x) => x.day, format: fmtDur, title: "Voice time per day" })),
      channelLists(d.channels));
  }

  function channelLists(channels) {
    const text = channels.filter((c) => c.messages > 0).sort((x, y) => y.messages - x.messages);
    const voice = channels.filter((c) => c.voiceMs > 0).sort((x, y) => y.voiceMs - x.voiceMs);
    if (!text.length && !voice.length) return null;
    return h("div", { class: "split2" },
      text.length ? h("div", { class: "hbars-wrap" }, h("b", null, "Text channels"),
        hbars(text, { value: (c) => c.messages, label: (c) => `# ${c.name}`, display: (c) => `${fmtCount(c.messages)} msgs` })) : null,
      voice.length ? h("div", { class: "hbars-wrap" }, h("b", null, "Voice channels"),
        hbars(voice, { value: (c) => c.voiceMs, label: (c) => `🔊 ${c.name}`, display: (c) => fmtDur(c.voiceMs) })) : null);
  }

  /* ── server stats ── */

  async function stats() {
    const d = await api(`${base}/motm/overview?${monthQuery()}`);
    clear(body);
    const tile = (n, label) => h("div", { class: "tile" }, h("strong", null, n), h("span", null, label));
    const days = d.daily.filter((x) => x.messages || x.voiceMs).length;
    body.append(
      h("div", { class: "tiles" },
        tile(fmtNumber(d.totals.messages), "Messages"),
        tile(fmtHours(d.totals.voiceMs), "Voice time"),
        tile(fmtNumber(d.totals.activeMembers), "Active members"),
        tile(days ? fmtNumber(Math.round(d.totals.messages / days)) : "0", "Messages per active day")),
      card(null, h("div", { class: "charts" },
        barChart(d.daily, { value: (x) => x.messages, label: (x) => x.day, format: fmtCount, title: "Messages per day" }),
        barChart(d.daily, { value: (x) => x.voiceMs, label: (x) => x.day, format: fmtDur, title: "Voice time per day" }),
        barChart(d.daily, { value: (x) => x.members, label: (x) => x.day, format: fmtCount, title: "Active members per day" }))),
      h("div", { class: "split2" },
        card("Top text channels", d.textChannels.length
          ? hbars(d.textChannels, { value: (c) => c.messages, label: (c) => `# ${c.name}`, display: (c) => `${fmtCount(c.messages)} msgs` })
          : empty("No messages yet")),
        card("Top voice channels", d.voiceChannels.length
          ? hbars(d.voiceChannels, { value: (c) => c.voiceMs, label: (c) => `🔊 ${c.name}`, display: (c) => fmtDur(c.voiceMs) })
          : empty("No voice time yet"))));
  }

  /* ── winners ── */

  async function winners() {
    const { history } = await api(`${base}/motm/history`);
    clear(body);
    if (!history.length) {
      body.append(card(null, empty("No winners yet", "The first award happens on the 1st of the month, or run /motm award to try it now.")));
      return;
    }
    body.append(card("Past winners", h("div", { class: "rows" }, history.map((w) => h("div", { class: "row" },
      avatar(w.user),
      h("div", { class: "row-main" },
        h("b", null, w.user.name),
        h("span", null, `${monthLabel(w.month)} · ${fmtPts(w.points)} points`),
        h("small", null, `💬 ${fmtCount(w.messages)} · 🎙️ ${fmtDur(w.voiceMs)} · ${new Date(w.awardedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}`)),
      w.kind === "manual" ? h("span", { class: "badge" }, "Early award") : null)))));
  }

  /* ── settings ── */

  async function settings() {
    const data = await api(`${base}/motm/config`);
    clear(body);
    const c = data.config || {};
    const s = { roleId: c.roleId || "", blacklistRoleId: c.blacklistRoleId || "", channelId: c.channelId || "", enabled: c.enabled !== false };
    const when = new Date(data.nextAwardAt).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });

    const form = card(null,
      data.problems.length ? h("div", { class: "notice warn" }, h("b", null, "Needs attention"), h("ul", null, data.problems.map((p) => h("li", null, p.replaceAll("**", ""))))) : null,
      h("div", { class: "notice" },
        h("b", null, data.configured ? (s.enabled ? "Active" : "Paused") : "Not set up yet"),
        h("span", null, data.configured && s.enabled ? `Next award: ${when} (the 1st at 00:00 UTC).` : "Choose a role and a channel below.")),
      field("Winner role", roleSelect(guild, s.roleId, (v) => { s.roleId = v; }), "Given to the most active member each month, then taken back on the next 1st. Pick a cosmetic role without admin or moderation permissions."),
      field("Blacklist role", roleSelect(guild, s.blacklistRoleId, (v) => { s.blacklistRoleId = v; }, "None"), "Members with this role are ignored: their activity can't win the month."),
      field("Announcement channel", channelSelect(guild, s.channelId, (v) => { s.channelId = v; }), "The winner is announced here."),
      toggle("Award the role automatically every month", s.enabled, (v) => { s.enabled = v; }),
      saveBar("Save settings", async () => {
        if (!s.roleId) throw new ApiError(400, "Choose the winner role first.");
        if (!s.channelId) throw new ApiError(400, "Choose an announcement channel first.");
        await api(`${base}/motm/config`, { method: "POST", body: { roleId: s.roleId, blacklistRoleId: s.blacklistRoleId || null, channelId: s.channelId, enabled: s.enabled } });
        toast("Member of the Month saved");
        await settings();
      }));

    const how = card("How points work",
      h("div", { class: "formula" },
        h("div", null, h("b", null, "Chat"), h("code", null, `√messages × ${data.formula.textWeight}`)),
        h("div", null, h("b", null, "Voice"), h("code", null, `hours × ${data.formula.voiceWeight}`)),
        h("div", null, h("b", null, "Total"), h("code", null, "chat + voice"))),
      h("p", { class: "hint-text" }, "Messages use a square root so spamming has diminishing returns; voice time is a steady bonus. Bots are never counted, and activity is tracked for everyone, so changing the blacklist applies to the whole month."));
    body.append(h("div", { class: "split" }, form, how));
  }

  /* ── start ── */

  loading();
  try {
    const first = await api(`${base}/motm/overview`);
    state.months = first.months;
    state.month = first.month;
    drawMonths();
  } catch (error) {
    fail(error);
    return;
  }
  await show();
}
