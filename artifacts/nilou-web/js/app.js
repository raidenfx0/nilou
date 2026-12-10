// Logged-in screens: the server picker and the per-server settings.
import { api, ApiError, h, clear, icon, toast, initials, fmtDate, fmtNumber } from "./lib.js";
import { motmTab } from "./motm.js";

/* ───────────────────────── shared form pieces ───────────────────────── */

let uid = 0;
const nextId = () => `f${++uid}`;

function field(label, control, hint) {
  const id = control.id || (control.id = nextId());
  return h("div", { class: "field" }, h("label", { for: id }, label), control, hint ? h("p", { class: "hint-text" }, hint) : null);
}

const input = (props = {}) => h("input", { type: "text", autocomplete: "off", ...props });
const area = (props = {}) => h("textarea", { rows: 4, ...props });

function toggle(label, checked, onChange) {
  const box = h("input", { type: "checkbox", role: "switch", checked: Boolean(checked), onchange: (e) => onChange?.(e.target.checked) });
  return h("label", { class: "switch" }, box, h("i", null), h("span", null, label));
}

function select(options, value, onChange, { placeholder } = {}) {
  const el = h("select", { onchange: (e) => onChange?.(e.target.value) });
  if (placeholder !== undefined) el.append(h("option", { value: "" }, placeholder));
  for (const o of options) {
    if (o.group) {
      const g = h("optgroup", { label: o.group });
      for (const c of o.items) g.append(h("option", { value: c.value }, c.label));
      el.append(g);
    } else el.append(h("option", { value: o.value }, o.label));
  }
  el.value = value ?? "";
  if (el.value !== String(value ?? "")) el.value = "";
  return el;
}

function channelSelect(guild, value, onChange, { kind = "text", placeholder = "Choose a channel" } = {}) {
  const byId = new Map(guild.channels.map((c) => [c.id, c]));
  let items = guild.channels.filter((c) => (kind === "category" ? c.kind === "category" : c.kind === "text" || c.kind === "announcement"));
  const groups = new Map();
  for (const c of items) {
    const parent = kind === "category" ? "Categories" : byId.get(c.parentId)?.name || "No category";
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push({ value: c.id, label: kind === "category" ? c.name : `# ${c.name}` });
  }
  return select([...groups].map(([group, list]) => ({ group, items: list })), value, onChange, { placeholder });
}

function roleSelect(guild, value, onChange, placeholder = "Choose a role") {
  return select(guild.roles.filter((r) => !r.managed).map((r) => ({ value: r.id, label: r.name })), value, onChange, { placeholder });
}

function colorField(value, onChange) {
  const hex = /^#[0-9a-f]{6}$/i.test(value || "") ? value : "#E84057";
  const picker = h("input", { type: "color", value: hex.toLowerCase(), "aria-label": "Colour" });
  const text = input({ value: hex, maxlength: 7, "aria-label": "Colour hex", class: "hex" });
  picker.addEventListener("input", () => { text.value = picker.value.toUpperCase(); onChange(text.value); });
  text.addEventListener("input", () => { if (/^#[0-9a-f]{6}$/i.test(text.value)) { picker.value = text.value.toLowerCase(); onChange(text.value); } });
  return h("div", { class: "color-field" }, picker, text);
}

const intToHex = (n) => (typeof n === "number" ? `#${n.toString(16).padStart(6, "0").toUpperCase()}` : /^#/.test(n || "") ? n : "#E84057");

// **bold** only, built from text nodes so nothing a user types can become markup.
function inline(text) {
  return String(text).split(/(\*\*[^*]+\*\*)/g).map((part) => (/^\*\*[^*]+\*\*$/.test(part) ? h("strong", null, part.slice(2, -2)) : part));
}

function embedPreview(get) {
  const box = h("div", { class: "embed-prev", "aria-label": "Preview" });
  const draw = () => {
    const e = get();
    clear(box);
    box.style.setProperty("--ec", e.color || "#E84057");
    const parts = [
      h("div", { class: "ep-body" },
        e.title ? h("b", null, e.title) : null,
        e.description ? h("p", null, inline(e.description)) : h("p", { class: "ep-empty" }, "Nothing to preview yet."),
        e.fields?.length ? h("div", { class: "ep-fields" }, e.fields.map(([name, value]) => h("div", null, h("b", null, name), h("span", null, inline(value))))) : null,
        e.image ? h("img", { src: e.image, alt: "", class: "ep-img", referrerpolicy: "no-referrer", onerror: (ev) => ev.target.remove() }) : null,
        e.footer ? h("small", null, e.footer) : null),
      e.thumbnail ? h("img", { src: e.thumbnail, alt: "", class: "ep-thumb", referrerpolicy: "no-referrer", onerror: (ev) => ev.target.remove() }) : null,
    ].filter(Boolean);
    box.append(...parts);
  };
  draw();
  return { el: box, draw };
}

function card(title, ...body) {
  return h("section", { class: "panel" }, title ? h("h3", null, title) : null, ...body);
}

function saveBar(label, onSave) {
  const btn = h("button", { class: "btn btn-primary", type: "button" }, label);
  btn.addEventListener("click", async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = "Saving";
    try {
      await onSave();
    } catch (error) {
      toast("Couldn't save", "bad", error instanceof ApiError ? error.message : "Something went wrong.");
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  });
  return h("div", { class: "savebar" }, btn);
}

const empty = (title, text) => h("div", { class: "empty" }, h("b", null, title), text ? h("p", null, text) : null);

/* ───────────────────────── server picker ───────────────────────── */

export async function renderPicker(root, { me, bot, navigate, refresh }) {
  clear(root);
  let data = me;
  let query = "";

  const list = h("div", { class: "picker-grid" });
  const draw = () => {
    clear(list);
    const q = query.trim().toLowerCase();
    const guilds = data.guilds.filter((g) => !q || g.name.toLowerCase().includes(q));
    if (!data.guilds.length) {
      list.append(empty("No servers to manage", "You need the Manage Server permission (or to own the server) to see it here."));
      return;
    }
    if (!guilds.length) {
      list.append(empty("No match", `No server name contains “${query}”.`));
      return;
    }
    guilds.forEach((g, i) => {
      const art = g.iconUrl
        ? h("img", { src: g.iconUrl, alt: "", loading: "lazy" })
        : h("span", { class: "gi-fallback" }, initials(g.name));
      const action = g.botPresent
        ? h("a", { class: "btn btn-primary btn-sm", href: `/dashboard/${g.id}`, "data-link": true }, "Manage")
        : h("a", { class: "btn btn-ghost btn-sm", href: g.inviteUrl, target: "_blank", rel: "noopener" }, "Add Nilou");
      list.append(h("article", { class: `gcard ${g.botPresent ? "" : "gcard-off"}`, style: { "--i": Math.min(i, 12) } },
        h("div", { class: "gi" }, art),
        h("div", { class: "gname" }, h("b", null, g.name), h("span", null, g.owner ? "You own this server" : g.botPresent ? "Nilou is in this server" : "Nilou isn't in this server yet")),
        action));
    });
  };

  const search = input({ type: "search", placeholder: "Search your servers", "aria-label": "Search servers", oninput: (e) => { query = e.target.value; draw(); } });
  const refreshBtn = h("button", { class: "btn btn-quiet", type: "button", onclick: async () => {
    refreshBtn.disabled = true;
    try {
      data = await refresh();
      draw();
      toast("Server list updated");
    } catch (e) {
      toast("Couldn't refresh", "bad", e.message);
    } finally { refreshBtn.disabled = false; }
  } }, icon("refresh"), "Refresh list");

  root.append(
    h("div", { class: "shell" },
      topbar(data.user, { crumb: null }),
      h("main", { class: "picker" },
        h("div", { class: "picker-head" },
          h("div", null,
            h("h1", null, "Choose a server"),
            h("p", null, "Only servers where you can manage the server are listed.")),
          h("div", { class: "picker-tools" }, data.guilds.length > 6 ? search : null, refreshBtn)),
        list)));
  draw();
  return {};
}

function topbar(user, { crumb } = {}) {
  return h("header", { class: "topbar" },
    h("a", { class: "brand", href: "/", "data-link": true, "aria-label": "Nilou home" }, h("img", { src: "/assets/logo.webp", alt: "" }), h("span", null, "Nilou")),
    crumb ? h("span", { class: "crumb" }, crumb) : null,
    h("div", { class: "who" },
      h("img", { src: user.avatarUrl, alt: "" }),
      h("span", null, user.globalName || user.username),
      h("a", { class: "btn btn-quiet btn-sm", href: "/auth/logout" }, icon("out"), "Log out")));
}

/* ───────────────────────── server settings ───────────────────────── */

const TABS = [
  ["overview", "Overview", "home"],
  ["welcome", "Welcome", "hand"],
  ["logging", "Logging", "log"],
  ["triggers", "Auto-responses", "bolt"],
  ["embed", "Send embed", "send"],
  ["support", "Tickets and support", "ticket"],
  ["warnings", "Warnings", "shield"],
  ["activity", "Activity", "cal"],
  ["motm", "Member of the Month", "star"],
];

export async function renderGuild(root, { me, guildId, tab, navigate, bot }) {
  clear(root);
  const content = h("div", { class: "content" }, h("div", { class: "loading" }, "Loading server"));
  const known = me.guilds.find((g) => g.id === guildId);
  const shell = h("div", { class: "shell" }, topbar(me.user, { crumb: known?.name || "Server" }));
  root.append(shell);
  shell.append(content);

  let summary;
  let config;
  try {
    [summary, config] = await Promise.all([api(`/api/guild/${guildId}`), api(`/api/guild/${guildId}/config`)]);
  } catch (error) {
    clear(content);
    const missing = error.status === 404;
    content.append(h("div", { class: "blocked" },
      icon("lock"),
      h("h1", null, missing ? "Nilou isn't in this server" : error.status === 403 ? "You can't manage this server" : "Couldn't open this server"),
      h("p", null, missing ? "Add Nilou first, then come back here." : error.status === 403 ? "You need the Manage Server permission, or to own the server." : error.message),
      h("div", { class: "cta" },
        missing && known?.inviteUrl ? h("a", { class: "btn btn-primary", href: known.inviteUrl, target: "_blank", rel: "noopener" }, "Add Nilou") : null,
        h("a", { class: "btn btn-ghost", href: "/dashboard", "data-link": true }, "Back to your servers"))));
    return {};
  }

  const ctx = {
    guild: summary,
    config,
    me,
    base: `/api/guild/${guildId}`,
    reload: async () => { ctx.config = await api(`/api/guild/${guildId}/config`); },
    go: (t) => navigate(`/dashboard/${guildId}/${t}`),
  };

  const nav = h("nav", { class: "side", "aria-label": "Server settings" },
    h("div", { class: "side-guild" },
      summary.iconUrl ? h("img", { src: summary.iconUrl, alt: "" }) : h("span", { class: "gi-fallback" }, initials(summary.name)),
      h("div", null, h("b", null, summary.name), h("span", null, `${fmtNumber(summary.memberCount)} members`))),
    ...TABS.map(([key, label, ic]) =>
      h("a", { class: `side-link ${key === tab ? "on" : ""}`, href: `/dashboard/${guildId}/${key}`, "data-link": true, "aria-current": key === tab ? "page" : undefined }, icon(ic), label)),
    h("a", { class: "side-link side-back", href: "/dashboard", "data-link": true }, icon("back"), "All servers"));

  clear(content);
  content.append(nav);
  // On phones the tab bar scrolls sideways: bring the open tab into view.
  requestAnimationFrame(() => {
    const on = nav.querySelector(".side-link.on");
    if (on && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = on.offsetLeft - nav.clientWidth / 2 + on.offsetWidth / 2;
  });
  const main = h("main", { class: "main" });
  content.append(main);

  const renderer = TAB_RENDERERS[tab] || TAB_RENDERERS.overview;
  main.append(h("div", { class: "page-head" }, h("h1", null, (TABS.find((t) => t[0] === tab) || TABS[0])[1])));
  try {
    await renderer(main, ctx);
  } catch (error) {
    main.append(empty("Couldn't load this page", error.message));
  }
  return {};
}

/* ── overview ── */

async function overview(main, { guild, config, go }) {
  const tile = (n, label) => h("div", { class: "tile" }, h("strong", null, n), h("span", null, label));
  const openTickets = config.tickets.filter((t) => t.open).length;
  const status = (on, text, tab) => h("a", { class: `status-row ${on ? "on" : ""}`, href: "#", onclick: (e) => { e.preventDefault(); go(tab); } },
    h("i", null), h("span", null, text), icon("back"));
  main.append(
    h("div", { class: "tiles" },
      tile(fmtNumber(guild.memberCount), "Members"),
      tile(guild.channels.filter((c) => c.kind === "text" || c.kind === "announcement").length, "Text channels"),
      tile(guild.roles.length, "Roles"),
      tile(`Tier ${guild.boostTier}`, `${guild.boostCount} boosts`)),
    card("Setup status",
      h("div", { class: "status-list" },
        status(Boolean(config.welcome), config.welcome ? "Welcome message is on" : "Welcome message isn't set up", "welcome"),
        status(config.logging.enabled, config.logging.enabled ? `Logging ${config.logging.events.length} event types` : "Logging is off", "logging"),
        status(config.triggers.length > 0, `${config.triggers.length} auto-${config.triggers.length === 1 ? "response" : "responses"}`, "triggers"),
        status(Boolean(config.support.modmail?.enabled), config.support.modmail?.enabled ? "ModMail is on" : "ModMail is off", "support"),
        status(openTickets > 0, `${openTickets} open ${openTickets === 1 ? "ticket" : "tickets"}`, "activity"),
        status(config.giveaways.some((g) => !g.ended), `${config.giveaways.filter((g) => !g.ended).length} running ${config.giveaways.filter((g) => !g.ended).length === 1 ? "giveaway" : "giveaways"}`, "activity"))));
}

/* ── welcome ── */

async function welcome(main, { guild, config, base, reload }) {
  const w = config.welcome || {};
  const s = {
    channelId: w.channelId || "",
    title: w.title || "",
    message: w.message || "",
    color: intToHex(w.color),
    thumbMode: w.thumbnail && w.thumbnail !== "avatar" ? (w.thumbnail === "none" ? "none" : "custom") : "avatar",
    thumbUrl: w.thumbnail && /^https?:/.test(w.thumbnail) ? w.thumbnail : "",
    image: w.image || "",
    showFields: w.showFields !== false,
  };
  const preview = embedPreview(() => ({
    title: `🌸 ✦ ${s.title || `Welcome to ${guild.name}!`}`,
    description: (s.message || "Welcome to **{server}**, {user}!")
      .replaceAll("{user}", "@NewMember").replaceAll("{server}", guild.name).replaceAll("{count}", String(guild.memberCount + 1))
      .replaceAll("{user.tag}", "newmember").replaceAll("{user.name}", "newmember"),
    color: s.color, image: s.image,
    thumbnail: s.thumbMode === "custom" ? s.thumbUrl : s.thumbMode === "avatar" ? "/assets/logo.webp" : "",
    fields: s.showFields ? [["🌺 Account Created", "3 years ago"], ["💧 Joined Server", "Today"], ["✨ Member Count", `**#${guild.memberCount + 1}**`]] : null,
    footer: "🌸 Nilou • ID: 000000000000000000",
  }));
  const upd = (k) => (e) => { s[k] = e?.target ? e.target.value : e; preview.draw(); };

  const thumb = select([{ value: "avatar", label: "The new member's avatar" }, { value: "none", label: "No thumbnail" }, { value: "custom", label: "A custom image" }], s.thumbMode, (v) => { s.thumbMode = v; urlField.hidden = v !== "custom"; preview.draw(); });
  const urlField = field("Thumbnail image URL", input({ value: s.thumbUrl, placeholder: "https://", oninput: upd("thumbUrl") }));
  urlField.hidden = s.thumbMode !== "custom";

  main.append(h("div", { class: "split" },
    h("div", null,
      card(null,
        field("Welcome channel", channelSelect(guild, s.channelId, (v) => { s.channelId = v; }), "Nilou posts here when someone joins."),
        field("Title", input({ value: s.title, maxlength: 200, placeholder: `Welcome to ${guild.name}!`, oninput: upd("title") })),
        field("Message", area({ value: s.message, maxlength: 1900, placeholder: "Welcome to {server}, {user}!", oninput: upd("message") }),
          "You can use {user}, {user.name}, {user.tag}, {server} and {count}."),
        field("Colour", colorField(s.color, upd("color"))),
        field("Thumbnail", thumb), urlField,
        field("Large image URL", input({ value: s.image, placeholder: "https://", oninput: upd("image") })),
        toggle("Show account age, join date and member count", s.showFields, (v) => { s.showFields = v; preview.draw(); }),
        saveBar("Save welcome message", async () => {
          if (!s.channelId) throw new ApiError(400, "Choose a welcome channel first.");
          await api(`${base}/welcome`, { method: "POST", body: { channelId: s.channelId, title: s.title, message: s.message, color: s.color, thumbnail: s.thumbMode === "custom" ? s.thumbUrl || "avatar" : s.thumbMode, image: s.image, showFields: s.showFields } });
          await reload();
          toast("Welcome message saved");
        }))),
    h("div", { class: "sticky" }, card("Preview", preview.el))));
}

/* ── logging ── */

const EVENT_LABELS = {
  messageDelete: "Message deleted", messageUpdate: "Message edited", memberJoin: "Member joined", memberLeave: "Member left",
  banAdd: "Member banned", banRemove: "Member unbanned", warn: "Warning issued", ticket: "Ticket opened or closed",
  kick: "Member kicked", roleAdd: "Role added", roleRemove: "Role removed", echo: "Echo command used",
};

async function logging(main, { guild, config, base, reload }) {
  const s = { enabled: config.logging.enabled, channelId: config.logging.channelId || "", events: new Set(config.logging.events) };
  main.append(card(null,
    toggle("Log server activity", s.enabled, (v) => { s.enabled = v; }),
    field("Log channel", channelSelect(guild, s.channelId, (v) => { s.channelId = v; }), "Choose a private channel that only staff can read."),
    h("fieldset", { class: "checks" }, h("legend", null, "What to log"),
      config.logEvents.map((key) => {
        const box = h("input", { type: "checkbox", checked: s.events.has(key), onchange: (e) => { e.target.checked ? s.events.add(key) : s.events.delete(key); } });
        return h("label", { class: "check" }, box, h("span", null, EVENT_LABELS[key] || key));
      })),
    saveBar("Save logging settings", async () => {
      if (s.enabled && !s.channelId) throw new ApiError(400, "Choose a log channel before turning logging on.");
      await api(`${base}/logging`, { method: "POST", body: { enabled: s.enabled, channelId: s.channelId, events: [...s.events] } });
      await reload();
      toast("Logging saved");
    })));
}

/* ── auto-responses ── */

async function triggers(main, ctx) {
  const { base } = ctx;
  const listEl = h("div", { class: "rows" });
  const heading = h("h3", null, "");
  const draw = () => {
    clear(listEl);
    heading.textContent = `Your auto-responses (${ctx.config.triggers.length})`;
    if (!ctx.config.triggers.length) { listEl.append(empty("No auto-responses yet", "Add a phrase above and Nilou will reply whenever someone says it.")); return; }
    for (const t of ctx.config.triggers) {
      listEl.append(h("div", { class: "row" },
        h("div", { class: "row-main" }, h("b", null, t.phrase), h("span", null, t.response), h("small", null, t.exact ? "Matches the whole message" : "Matches anywhere in a message")),
        h("button", { class: "btn btn-danger btn-sm", type: "button", "aria-label": `Remove ${t.phrase}`, onclick: async (e) => {
          e.currentTarget.disabled = true;
          try {
            await api(`${base}/triggers/remove`, { method: "POST", body: { phrase: t.phrase } });
            await ctx.reload(); draw(); toast("Auto-response removed");
          } catch (err) { toast("Couldn't remove it", "bad", err.message); e.currentTarget.disabled = false; }
        } }, icon("trash"), "Remove")));
    }
  };
  const phrase = input({ maxlength: 100, placeholder: "good morning" });
  const response = area({ rows: 3, maxlength: 2000, placeholder: "Good morning! Hydrate before you dance." });
  let exact = false;
  main.append(
    card("Add an auto-response",
      field("When someone says", phrase),
      field("Nilou replies", response),
      toggle("Only when the whole message matches", false, (v) => { exact = v; }),
      saveBar("Add auto-response", async () => {
        await api(`${base}/triggers/add`, { method: "POST", body: { phrase: phrase.value, response: response.value, exact } });
        phrase.value = ""; response.value = "";
        await ctx.reload(); draw(); toast("Auto-response added");
      })),
    h("section", { class: "panel" }, heading, listEl));
  draw();
}

/* ── send embed ── */

async function embed(main, { guild, base }) {
  const s = { channelId: "", title: "", description: "", color: "#E84057", footer: "", image: "", thumbnail: "" };
  const preview = embedPreview(() => ({ ...s, title: s.title ? `✦ ${s.title}` : "", footer: s.footer ? `🌸 ${s.footer}` : "" }));
  const upd = (k) => (e) => { s[k] = e?.target ? e.target.value : e; preview.draw(); };
  main.append(h("div", { class: "split" },
    h("div", null, card(null,
      field("Channel", channelSelect(guild, "", (v) => { s.channelId = v; }), "Nilou sends it here, as you. You need permission to post in that channel."),
      field("Title", input({ maxlength: 250, oninput: upd("title") })),
      field("Description", area({ rows: 6, maxlength: 4000, oninput: upd("description") })),
      field("Colour", colorField(s.color, upd("color"))),
      field("Footer", input({ maxlength: 200, oninput: upd("footer") })),
      field("Large image URL", input({ placeholder: "https://", oninput: upd("image") })),
      field("Thumbnail URL", input({ placeholder: "https://", oninput: upd("thumbnail") })),
      saveBar("Send embed", async () => {
        if (!s.channelId) throw new ApiError(400, "Choose a channel first.");
        await api(`${base}/embed`, { method: "POST", body: s });
        toast("Embed sent");
      }))),
    h("div", { class: "sticky" }, card("Preview", preview.el))));
}

/* ── tickets and support ── */

const BTN_STYLES = [["primary", "Blurple"], ["secondary", "Grey"], ["success", "Green"], ["danger", "Red"]];

async function support(main, ctx) {
  const { guild, base, config } = ctx;
  const sup = config.support;
  const post = async (body, message) => { await api(`${base}/support/config`, { method: "POST", body }); await ctx.reload(); toast(message); };

  /* Ticket panel */
  const t = JSON.parse(JSON.stringify(sup.ticket || { panelMode: "buttons", panelOptions: [], panelEmbed: {} }));
  t.panelEmbed ||= { title: "", description: "", color: "#E84057", footer: "", imageUrl: "", thumbnailUrl: "" };
  const optsEl = h("div", { class: "opts" });
  const drawOpts = () => {
    clear(optsEl);
    t.panelOptions.forEach((o, i) => {
      optsEl.append(h("div", { class: "opt" },
        h("div", { class: "opt-grid" },
          field("Label", input({ value: o.label, maxlength: 80, oninput: (e) => { o.label = e.target.value; if (!o._keyTouched) o.key = e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || o.key; } })),
          field("Emoji", input({ value: o.emoji || "", maxlength: 40, oninput: (e) => { o.emoji = e.target.value; } })),
          field("Description", input({ value: o.description || "", maxlength: 100, oninput: (e) => { o.description = e.target.value; } })),
          field("Opens tickets in", channelSelect(guild, o.categoryId || "", (v) => { o.categoryId = v; }, { kind: "category", placeholder: "No category" })),
          field("Button colour", select(BTN_STYLES.map(([value, label]) => ({ value, label })), o.style || "primary", (v) => { o.style = v; }))),
        h("button", { class: "btn btn-danger btn-sm", type: "button", onclick: () => { t.panelOptions.splice(i, 1); drawOpts(); } }, icon("trash"), "Remove topic")));
    });
    if (t.panelOptions.length < 25) optsEl.append(h("button", { class: "btn btn-quiet", type: "button", onclick: () => {
      t.panelOptions.push({ key: `topic-${t.panelOptions.length + 1}`, label: "New topic", description: "", emoji: "", categoryId: "", style: "primary" });
      drawOpts();
    } }, icon("plus"), "Add topic"));
  };
  drawOpts();

  let panelChannel = "";
  const ticketCard = card("Ticket panel",
    h("p", { class: "lead" }, "Members pick a topic on the panel and Nilou opens a private ticket channel for them."),
    field("Panel style", select([{ value: "buttons", label: "One button per topic" }, { value: "select", label: "Drop-down menu" }], t.panelMode, (v) => { t.panelMode = v; })),
    field("Panel title", input({ value: t.panelEmbed.title || "", maxlength: 250, oninput: (e) => { t.panelEmbed.title = e.target.value; } })),
    field("Panel text", area({ value: t.panelEmbed.description || "", maxlength: 3500, oninput: (e) => { t.panelEmbed.description = e.target.value; } }), "Reply templates can use {user}, {type}, {reason} and {channel}."),
    field("Panel colour", colorField(t.panelEmbed.color, (v) => { t.panelEmbed.color = v; })),
    h("h4", null, "Topics"), optsEl,
    saveBar("Save ticket settings", async () => {
      const body = { ticket: { panelMode: t.panelMode, panelOptions: t.panelOptions.map(({ _keyTouched, ...o }) => o), panelEmbed: t.panelEmbed, openedEmbed: t.openedEmbed, openedLogEmbed: t.openedLogEmbed, closedEmbed: t.closedEmbed } };
      await post(body, "Ticket settings saved");
    }),
    h("div", { class: "publish" },
      field("Post the panel in", channelSelect(guild, "", (v) => { panelChannel = v; })),
      h("button", { class: "btn btn-ghost", type: "button", onclick: async (e) => {
        if (!panelChannel) return toast("Choose a channel first", "bad");
        e.currentTarget.disabled = true;
        try { await api(`${base}/support/panel`, { method: "POST", body: { channelId: panelChannel } }); toast("Panel posted"); }
        catch (err) { toast("Couldn't post the panel", "bad", err.message); }
        finally { e.currentTarget.disabled = false; }
      } }, icon("send"), "Post panel")));

  /* ModMail */
  const mm = { enabled: false, categoryId: "", logChannelId: "", staffRoleId: "", responseTimeoutMinutes: 15, ...(sup.modmail || {}) };
  const modmailCard = card("ModMail",
    h("p", { class: "lead" }, "Members message Nilou directly and staff reply from a private channel."),
    toggle("Turn on ModMail", mm.enabled, (v) => { mm.enabled = v; }),
    field("Category for ModMail channels", channelSelect(guild, mm.categoryId, (v) => { mm.categoryId = v; }, { kind: "category", placeholder: "Choose a category" })),
    field("Log channel", channelSelect(guild, mm.logChannelId, (v) => { mm.logChannelId = v; })),
    field("Staff role", roleSelect(guild, mm.staffRoleId, (v) => { mm.staffRoleId = v; })),
    field("Minutes to wait for a reply", input({ type: "number", min: 1, max: 1440, value: mm.responseTimeoutMinutes, oninput: (e) => { mm.responseTimeoutMinutes = Number(e.target.value) || 15; } })),
    saveBar("Save ModMail", () => post({ modmail: {
      enabled: mm.enabled, categoryId: mm.categoryId, logChannelId: mm.logChannelId, staffRoleId: mm.staffRoleId, responseTimeoutMinutes: mm.responseTimeoutMinutes,
      categories: mm.categories?.length ? mm.categories : [{ key: "general", label: "General support", description: "Questions and help", emoji: "" }],
      embeds: mm.embeds,
    } }, "ModMail saved")));

  /* Boost thank-you + Twitch */
  const simple = (key, title, lead, { role, placeholder = "Thank you, {user}!" } = {}) => {
    const c = { enabled: false, channelId: "", roleId: "", content: "", ...(sup[key] || {}) };
    return card(title,
      h("p", { class: "lead" }, lead),
      toggle("Turn on", c.enabled, (v) => { c.enabled = v; }),
      field("Channel", channelSelect(guild, c.channelId, (v) => { c.channelId = v; })),
      role ? field("Subscriber role", roleSelect(guild, c.roleId, (v) => { c.roleId = v; })) : null,
      field("Message", area({ value: c.content, maxlength: 2000, placeholder, oninput: (e) => { c.content = e.target.value; } })),
      saveBar("Save", () => post({ [key]: { enabled: c.enabled, channelId: c.channelId, ...(role ? { roleId: c.roleId } : {}), content: c.content, embed: c.embed } }, `${title} saved`)));
  };

  main.append(ticketCard, modmailCard,
    simple("boost", "Boost thank-you", "Nilou thanks members when they boost the server.", { placeholder: "Thank you for the boost, {user}!" }),
    simple("twitchSubscriber", "Twitch subscriber thank-you", "Nilou thanks members when they get the Twitch subscriber role.", { role: true, placeholder: "Thanks for subscribing on Twitch, {user}!" }));
}

/* ── warnings ── */

async function warnings(main, ctx) {
  const { base } = ctx;
  const holder = h("div");
  main.append(holder);
  const load = async () => {
    const { warnings: rows, users } = await api(`${base}/warnings`);
    clear(holder);
    if (!rows.length) { holder.append(empty("No active warnings", "Warnings given with /warn show up here.")); return; }
    holder.append(card(`${rows.length} active ${rows.length === 1 ? "warning" : "warnings"}`, h("div", { class: "rows" }, rows.map((w) => {
      const who = users[w.user_id];
      const mod = users[w.moderator_id];
      return h("div", { class: "row" },
        who?.avatarUrl ? h("img", { class: "avatar", src: who.avatarUrl, alt: "" }) : h("span", { class: "avatar" }, "?"),
        h("div", { class: "row-main" },
          h("b", null, who?.name || w.user_id),
          h("span", null, w.reason || "No reason given"),
          h("small", null, `${w.points ?? 1} ${Number(w.points) === 1 ? "point" : "points"} · by ${mod?.name || w.moderator_id} · ${fmtDate(w.created_at)}`)),
        h("button", { class: "btn btn-danger btn-sm", type: "button", onclick: async (e) => {
          e.currentTarget.disabled = true;
          try { await api(`${base}/warnings/remove`, { method: "POST", body: { id: w.id } }); toast("Warning removed"); await load(); }
          catch (err) { toast("Couldn't remove it", "bad", err.message); e.currentTarget.disabled = false; }
        } }, icon("x"), "Remove"));
    }))));
  };
  await load();
}

/* ── activity (read-only) ── */

async function activity(main, ctx) {
  const { config, guild, base } = ctx;
  const chan = (id) => guild.channels.find((c) => c.id === id)?.name;
  const row = (title, sub, meta) => h("div", { class: "row" }, h("div", { class: "row-main" }, h("b", null, title), sub ? h("span", null, sub) : null, meta ? h("small", null, meta) : null));

  const tickets = config.tickets.length
    ? config.tickets.slice(0, 15).map((t) => row(`${t.type || "Ticket"} ${t.open ? "(open)" : "(closed)"}`, t.reason || "No reason given", `${chan(t.channelId) ? `#${chan(t.channelId)} · ` : ""}${fmtDate(t.openedAt)}`))
    : [empty("No tickets yet")];
  const gws = config.giveaways.length
    ? config.giveaways.map((g) => row(g.prize, `${g.winnerCount} ${g.winnerCount === 1 ? "winner" : "winners"}`, g.ended ? "Ended" : `Ends ${fmtDate(g.endTime)}`))
    : [empty("No giveaways yet", "Start one with /giveaway.")];
  const stickies = config.stickies.length
    ? config.stickies.map((s) => row(s.title || "Sticky message", s.content.slice(0, 120), chan(s.channelId) ? `#${chan(s.channelId)}` : ""))
    : [empty("No sticky messages")];

  const eventsBox = h("div", { class: "rows" }, h("div", { class: "loading" }, "Loading events"));
  main.append(
    card("Recent tickets", h("div", { class: "rows" }, tickets)),
    card("Giveaways", h("div", { class: "rows" }, gws)),
    card("Sticky messages", h("div", { class: "rows" }, stickies)),
    card("Scheduled server events", eventsBox));
  try {
    const { events } = await api(`${base}/events`);
    clear(eventsBox);
    if (!events.length) eventsBox.append(empty("No scheduled events", "Create events in Discord and they show up here."));
    for (const e of events) eventsBox.append(h("div", { class: "row" }, h("div", { class: "row-main" }, h("b", null, e.name), e.description ? h("span", null, e.description.slice(0, 140)) : null, h("small", null, fmtDate(e.startTime))), h("a", { class: "btn btn-quiet btn-sm", href: e.url, target: "_blank", rel: "noopener" }, icon("external"), "Open in Discord")));
  } catch (error) {
    clear(eventsBox);
    eventsBox.append(empty("Couldn't load events", error.message));
  }
}

const motm = (main, ctx) => motmTab(main, ctx, { card, field, roleSelect, channelSelect, toggle, saveBar, empty });
const TAB_RENDERERS = { overview, welcome, logging, triggers, embed, support, warnings, activity, motm };
