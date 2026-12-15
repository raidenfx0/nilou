// Small helpers for the colourless "container" look (Discord Components V2).
//
// A container with no accent colour has no coloured edge, so it reads as a quiet
// rounded box. Messages sent with the V2 flag cannot also carry `content` or
// `embeds`, and the flag can never be removed from a message afterwards.
//
// Two levels:
//   card(...)   one ready-made quiet card, for most replies
//   view(...)   a container built from parts (text, section, gallery, rows) for the
//               richer screens such as /help
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} from "discord.js";

export const V2 = MessageFlags.IsComponentsV2;
export const PRIVATE = V2 | MessageFlags.Ephemeral;

// Discord's limits for one V2 message.
export const MAX_COMPONENTS = 40;
export const MAX_TEXT = 4000;

// Nothing in a reply may ping anyone, whatever text it holds.
export const NO_PINGS = { parse: [] };

// ── Small pieces ─────────────────────────────────────────────────────────────

/** One block of markdown text. */
export const text = (content) => new TextDisplayBuilder().setContent(String(content));

/** Small, dim text (Discord's "-#" subtext). */
export const dim = (content) => `-# ${content}`;

/** Cuts `value` to `max` characters, ending in an ellipsis when it was longer. */
export function clip(value, max) {
  const s = String(value ?? "");
  return s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

const STYLES = {
  secondary: ButtonStyle.Secondary,
  primary: ButtonStyle.Primary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
};

/**
 * A button. Give `url` for a link button, otherwise `id` for one the bot handles.
 * `emoji` is a plain unicode emoji. Plain buttons are the grey style so the card
 * stays colourless.
 */
export function button({ id, url, label, emoji, style = "secondary", disabled = false }) {
  const b = new ButtonBuilder();
  if (url) b.setStyle(ButtonStyle.Link).setURL(url);
  else b.setStyle(STYLES[style] ?? ButtonStyle.Secondary).setCustomId(id);
  if (label) b.setLabel(label);
  if (emoji) b.setEmoji(emoji);
  if (disabled) b.setDisabled(true);
  return b;
}

/** A row of buttons (up to 5). */
export const buttons = (...items) => new ActionRowBuilder().addComponents(...items);

/**
 * A drop-down menu in its own row.
 * options: [{ label, value, description?, emoji?, default? }]
 */
export function menu({ id, placeholder, options }) {
  const m = new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).addOptions(options);
  return new ActionRowBuilder().addComponents(m);
}

/**
 * Text on the left and one accessory on the right: a picture (`art`: a URL) or a
 * button. With neither, it is plain text, because a section needs an accessory.
 */
export function section(lines, { art, button: accessory } = {}) {
  const parts = (Array.isArray(lines) ? lines : [lines]).map((l) => text(l));
  if (!art && !accessory) return parts;
  const s = new SectionBuilder().addTextDisplayComponents(...parts);
  if (accessory) s.setButtonAccessory(accessory);
  else s.setThumbnailAccessory((t) => t.setURL(art));
  return s;
}

/** A thin dividing line. */
export const rule = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);

/** Empty breathing room, no line. */
export const gap = () => new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Large);

/** A full-width picture, e.g. `attachment://banner.png` or a web address. */
export function picture(url, alt) {
  const item = new MediaGalleryItemBuilder().setURL(url);
  if (alt) item.setDescription(alt);
  return new MediaGalleryBuilder().addItems(item);
}

// ── Putting it together ──────────────────────────────────────────────────────

/**
 * Builds the message from parts, in order. Parts can be any of the pieces above
 * (arrays are flattened, `null` and `false` are skipped), so a screen can say
 * `cond && rule()` without an if.
 *
 * Returns something that can be passed straight to reply, editReply or
 * channel.send. Pass `files` when a part points at `attachment://name`.
 */
export function view(parts, { files } = {}) {
  const box = new ContainerBuilder(); // no accent colour: colourless
  for (const part of parts.flat(Infinity)) {
    if (!part) continue;
    if (part instanceof TextDisplayBuilder) box.addTextDisplayComponents(part);
    else if (part instanceof SectionBuilder) box.addSectionComponents(part);
    else if (part instanceof SeparatorBuilder) box.addSeparatorComponents(part);
    else if (part instanceof MediaGalleryBuilder) box.addMediaGalleryComponents(part);
    else if (part instanceof ActionRowBuilder) box.addActionRowComponents(part);
    else throw new TypeError(`kit.view: cannot place ${part?.constructor?.name ?? typeof part}`);
  }
  const out = { components: [box], flags: V2, allowedMentions: NO_PINGS };
  if (files?.length) out.files = files;
  return out;
}

/**
 * The same message, ready for `interaction.update`: the flag stays, and any old
 * pictures are dropped unless this message brings its own `files`.
 */
export function edit(message, { files } = {}) {
  const out = { ...message, flags: V2, attachments: [] };
  if (files) out.files = files;
  return out;
}

/**
 * A message that was sent before the container look (an embed) cannot be edited into
 * a container unless its old content and embeds are cleared in the same edit. A
 * message that is already a container must not get them at all.
 */
export function legacyClear(interaction) {
  const already = interaction?.message?.flags?.has?.(V2);
  return already ? {} : { content: null, embeds: [] };
}

// ── Checks (used by the tests, and cheap enough for a startup assert) ────────

/** Every component Discord would count, nested ones included. */
export function countComponents(message) {
  const walk = (n) =>
    1 +
    (n.accessory ? walk(n.accessory) : 0) +
    (n.components ?? []).reduce((sum, c) => sum + walk(c), 0) +
    (n.items ?? []).length;
  return (message.components ?? []).map((c) => c.toJSON?.() ?? c).reduce((sum, n) => sum + walk(n), 0);
}

/** All the text a message shows, for the 4,000 character limit. */
export function textLength(message) {
  const walk = (n) =>
    (n.type === 10 ? String(n.content ?? "").length : 0) +
    (n.accessory ? walk(n.accessory) : 0) +
    (n.components ?? []).reduce((sum, c) => sum + walk(c), 0);
  return (message.components ?? []).map((c) => c.toJSON?.() ?? c).reduce((sum, n) => sum + walk(n), 0);
}

// ── Ready-made cards ─────────────────────────────────────────────────────────

/**
 * One quiet card.
 *   title   bold first line
 *   sub     dim line under the title
 *   art     optional small picture URL shown to the right of the title
 *   lines   plain text lines
 *   image   optional picture shown full width, e.g. "attachment://card.png"
 *   alt     description of the picture for screen readers
 *   footer  dim last line
 *   rows    action rows (buttons or menus), placed under a thin divider
 */
export function card({ title, sub, art, lines = [], image, alt, footer, rows = [] }) {
  const head = `**${title}**` + (sub ? `\n-# ${sub}` : "");
  return view([
    section(head, { art }),
    lines.map((line) => text(line)),
    image && picture(image, alt),
    footer && text(dim(footer)),
    rows.length > 0 && rule(),
    rows,
  ]);
}

/** A plain one-line reply that cannot ping. */
export function say(content) {
  return { content, allowedMentions: NO_PINGS };
}
