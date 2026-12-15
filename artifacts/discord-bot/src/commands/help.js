import { SlashCommandBuilder } from "discord.js";
import {
  PRIVATE,
  button,
  buttons,
  card,
  clip,
  dim,
  edit,
  legacyClear,
  menu,
  picture,
  rule,
  section,
  text,
  view,
} from "../ui/kit.js";
import { bannerFile } from "../ui/banner.js";
import { commandIds, mention } from "../ui/commands.js";

const SUPPORT_LINK = "https://discord.gg/9zB8bdmCj7";
const YOUTUBE_LINK = "https://youtu.be/ysb3arIht0M?si=4t69-TsHYjkgzd3f";

const BANNER_NAME = "nilou-help.png";
const PAGE_MAX = 12; // commands on one page of a long category
const SINGLE_PAGE_MAX = 16; // a category this size or smaller is one page

// ── What is in each category ────────────────────────────────────────────────
// Paths name a command ("ping") or one of its subcommands ("music play"). A bare
// command name claims all its subcommands. The words and the "/name" come from the
// real command definitions, so this list only decides where each command lives.
// A test fails when a command has no home here, so help cannot fall out of date.
export const CATEGORIES = [
  {
    id: "general", label: "General", emoji: "📋", blurb: "Everyday tools and bot info",
    groups: [{ paths: ["help", "ping", "botinfo", "serverinfo", "nilou", "ai", "timestamp", "afk", "countdown", "echo"] }],
  },
  {
    id: "music", label: "Music", emoji: "🎵", blurb: "Play, queue, stats, Last.fm",
    groups: [
      { title: "Playback", paths: ["music play", "music insert", "music pause", "music resume", "music stop", "music skip", "music previous", "music skipto", "music seek", "music join", "music leave"] },
      { title: "Queue", paths: ["music queue", "music nowplaying", "nowplaying", "music move", "music remove", "music shuffle", "music clear"] },
      { title: "Modes", paths: ["music loop", "music autoplay", "music volume", "music 247"] },
      { title: "Stats and Last.fm", paths: ["music stats", "music toptracks", "connect", "fm", "fmrecent", "scrobble", "musichelp"] },
    ],
  },
  {
    id: "economy", label: "Economy", emoji: "💵", blurb: "Coins, rewards, shop, gambling",
    groups: [
      { title: "Theater economy", paths: ["economy", "collect"] },
      { title: "Gambling hall", paths: ["gamble"] },
    ],
  },
  {
    id: "games", label: "Games", emoji: "🎲", blurb: "Counting and emoji hunt",
    groups: [
      { title: "Counting", paths: ["counting"] },
      { title: "Emoji hunt", paths: ["emojihunt"] },
    ],
  },
  {
    id: "genshin", label: "Genshin", emoji: "⚔️", blurb: "Builds, artifacts, Crit Value",
    groups: [{ paths: ["register", "profile", "build", "list", "top_artifacts", "cv_calc", "about"] }],
  },
  {
    id: "moderation", label: "Moderation", emoji: "🔒", blurb: "Bans, warnings, logs, safety",
    groups: [
      { title: "Actions", paths: ["ban", "kick", "timeout", "warn", "purge"] },
      { title: "Logs and safety", paths: ["logging", "ghostping", "adminrole"] },
    ],
  },
  {
    id: "support", label: "Support", emoji: "🎫", blurb: "Tickets and private ModMail",
    groups: [
      { title: "Tickets", paths: ["ticket", "delete"] },
      { title: "ModMail", paths: ["modmail"] },
    ],
  },
  {
    id: "community", label: "Community", emoji: "🌸", blurb: "Welcome, roles, starboards",
    groups: [
      { title: "Messages", paths: ["welcome", "sticky", "reactionrole"] },
      { title: "Starboards", paths: ["starboard"] },
      { title: "Roles", paths: ["role"] },
    ],
  },
  {
    id: "automation", label: "Automation", emoji: "⚡", blurb: "Triggers, giveaways, embeds",
    groups: [{ paths: ["trigger", "giveaway", "drops", "embed"] }],
  },
];

const MORE = { id: "more", label: "More", emoji: "✨", blurb: "Newer commands", groups: [{ paths: [] }] };

// ── Reading the real commands ───────────────────────────────────────────────

/** Every runnable command as { path, top, desc }: "music play", "ping", ... */
export function listEntries(commands) {
  const entries = [];
  for (const cmd of commands.values()) {
    const json = cmd.data.toJSON();
    const subs = (json.options ?? []).filter((o) => o.type === 1 || o.type === 2);
    if (subs.length === 0) {
      entries.push({ path: json.name, top: json.name, desc: json.description });
      continue;
    }
    for (const o of subs) {
      if (o.type === 1) {
        entries.push({ path: `${json.name} ${o.name}`, top: json.name, desc: o.description });
      } else {
        for (const s of o.options ?? []) {
          entries.push({ path: `${json.name} ${o.name} ${s.name}`, top: json.name, desc: s.description });
        }
      }
    }
  }
  return entries;
}

/** Index of the group (and place in it) that claims this entry, or null. */
function claim(entry, groups) {
  for (let g = 0; g < groups.length; g += 1) {
    const at = groups[g].paths.indexOf(entry.path);
    if (at !== -1) return { g, at };
  }
  for (let g = 0; g < groups.length; g += 1) {
    const at = groups[g].paths.indexOf(entry.top);
    if (at !== -1) return { g, at };
  }
  return null;
}

/**
 * The help model: each category with its commands grouped and sorted. Commands no
 * category claims land in a trailing "More" category, so nothing is ever hidden.
 */
export function buildHelp(commands) {
  const entries = listEntries(commands);
  const all = [...CATEGORIES, MORE];
  const homes = new Map(); // entry path -> category id
  const categories = all.map((cat) => ({ ...cat, items: [] }));

  for (const entry of entries) {
    let placed = false;
    for (const cat of categories) {
      if (cat === categories[categories.length - 1]) break;
      const hit = claim(entry, cat.groups);
      if (hit) {
        cat.items.push({ ...entry, g: hit.g, at: hit.at, order: cat.items.length });
        homes.set(entry.path, cat.id);
        placed = true;
        break;
      }
    }
    if (!placed) {
      const more = categories[categories.length - 1];
      more.items.push({ ...entry, g: 0, at: 0, order: more.items.length });
      homes.set(entry.path, more.id);
    }
  }

  const result = [];
  for (const cat of categories) {
    if (cat.items.length === 0) continue;
    const groups = cat.groups.map((g) => ({ title: g.title, entries: [] }));
    cat.items.sort((a, b) => a.g - b.g || a.at - b.at || a.order - b.order);
    for (const item of cat.items) groups[item.g].entries.push(item);
    result.push({
      id: cat.id,
      label: cat.label,
      emoji: cat.emoji,
      blurb: cat.blurb,
      count: cat.items.length,
      groups: groups.filter((g) => g.entries.length > 0),
    });
  }
  return { categories: result, total: entries.length, homes };
}

/**
 * Splits a category's groups into pages. A small category is one page. A long one
 * keeps each group whole where it can and starts a new page rather than leaving a
 * group half on each; a group longer than a page is cut into even parts.
 */
export function paginate(groups, max = PAGE_MAX, single = SINGLE_PAGE_MAX) {
  const total = groups.reduce((n, g) => n + g.entries.length, 0);
  if (total <= single) return [groups.filter((g) => g.entries.length > 0)];

  const pages = [];
  let page = [];
  let used = 0;
  const flush = () => {
    if (page.length) pages.push(page);
    page = [];
    used = 0;
  };
  for (const group of groups) {
    const n = group.entries.length;
    if (n === 0) continue;
    const parts = Math.ceil(n / max);
    const size = Math.ceil(n / parts);
    for (let i = 0; i < n; i += size) {
      const chunk = group.entries.slice(i, i + size);
      if (used > 0 && used + chunk.length > max) flush();
      page.push({ title: group.title, entries: chunk });
      used += chunk.length;
    }
  }
  flush();
  return pages.length ? pages : [[]];
}

// ── Screens ─────────────────────────────────────────────────────────────────

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function overviewMessage(help) {
  const banner = bannerFile(
    { kicker: "Nilou", title: "Command Center", sub: `${help.total} commands · ${help.categories.length} categories` },
    BANNER_NAME,
  );
  return view(
    [
      picture(`attachment://${BANNER_NAME}`, "Nilou Command Center"),
      text("**Everything Nilou can do.**\n-# Pick a category. Tap a command name to use it."),
      help.categories.map((cat) =>
        section(`**${cat.emoji}  ${cat.label}**\n-# ${cat.blurb}`, {
          button: button({ id: `help_open:${cat.id}`, label: "Open" }),
        }),
      ),
      rule(),
      buttons(
        button({ url: SUPPORT_LINK, label: "Support" }),
        button({ url: YOUTUBE_LINK, label: "YouTube", emoji: "▶️" }),
      ),
    ],
    { files: [banner] },
  );
}

export function categoryMessage(help, id, page = 0, ids = new Map()) {
  const cat = help.categories.find((c) => c.id === id);
  if (!cat) return overviewMessage(help);

  const pages = paginate(cat.groups);
  const p = Math.min(Math.max(0, page), pages.length - 1);
  const sub = `${plural(cat.count, "command")}${pages.length > 1 ? ` · page ${p + 1} of ${pages.length}` : ""}`;

  const blocks = pages[p].map((group) => {
    // The command on one line, what it does in small text under it: the same
    // rhythm on a phone and on a desktop, with no ragged half-lines.
    const lines = group.entries.map((e) => `${mention(e.path, ids)}\n${dim(clip(e.desc, 80))}`);
    return text(group.title ? [`**${group.title}**`, ...lines].join("\n") : lines.join("\n"));
  });

  return view([
    section(`**${cat.emoji}  ${cat.label}**\n${dim(sub)}`, {
      button: button({ id: "help_home", label: "Back", emoji: "◀️" }),
    }),
    rule(),
    blocks,
    rule(),
    pages.length > 1 &&
      buttons(
        button({ id: `help_prev:${cat.id}:${p}`, emoji: "◀️", disabled: p === 0 }),
        button({ id: "help_page_indicator", label: `${p + 1} / ${pages.length}`, disabled: true }),
        button({ id: `help_next:${cat.id}:${p}`, emoji: "▶️", disabled: p >= pages.length - 1 }),
      ),
    menu({
      id: "help_category",
      placeholder: "Jump to a category",
      options: help.categories.map((c) => ({
        label: c.label,
        value: c.id,
        description: clip(c.blurb, 100),
        emoji: c.emoji,
        default: c.id === cat.id,
      })),
    }),
  ]);
}

// ── Command and handlers ────────────────────────────────────────────────────

export const data = new SlashCommandBuilder()
  .setName("help")
  .setDescription("Browse everything Nilou can do");

async function context(client) {
  return { help: buildHelp(client.commands), ids: await commandIds(client) };
}

export async function execute(interaction) {
  const { help } = await context(interaction.client);
  await interaction.reply({ ...overviewMessage(help), flags: PRIVATE });
}

/** The category drop-down (also used by help messages sent before this design). */
export async function handleHelpSelect(interaction) {
  const { help, ids } = await context(interaction.client);
  await interaction.update({
    ...edit(categoryMessage(help, interaction.values[0], 0, ids)),
    ...legacyClear(interaction),
  });
}

export async function handleHelpButton(interaction) {
  const id = interaction.customId;

  if (id === "help_page_indicator") {
    await interaction.deferUpdate();
    return;
  }

  if (id === "help_close") {
    await interaction.update({
      ...edit(card({ title: "Help closed", sub: "Use /help whenever you need it." })),
      ...legacyClear(interaction),
    });
    return;
  }

  const { help, ids } = await context(interaction.client);
  let message;

  if (id === "help_home") {
    message = overviewMessage(help);
  } else if (id.startsWith("help_open:")) {
    message = categoryMessage(help, id.slice("help_open:".length), 0, ids);
  } else if (id.startsWith("help_prev:") || id.startsWith("help_next:")) {
    const [kind, cat, page] = id.split(":");
    message = categoryMessage(help, cat, Number(page) + (kind === "help_next" ? 1 : -1), ids);
  } else {
    await interaction.deferUpdate();
    return;
  }

  await interaction.update({ ...edit(message), ...legacyClear(interaction) });
}
