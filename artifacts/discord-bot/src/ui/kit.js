// Small helpers for the colourless "container" look (Discord Components V2).
//
// A container with no accent colour has no coloured edge, so it reads as a quiet
// rounded box. Messages sent with the V2 flag cannot also carry `content` or
// `embeds`, and the flag can never be removed from a message afterwards.
import {
  ContainerBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
} from "discord.js";

export const V2 = MessageFlags.IsComponentsV2;
export const PRIVATE = V2 | MessageFlags.Ephemeral;

// Nothing in a reply may ping anyone, whatever text it holds.
export const NO_PINGS = { parse: [] };

const text = (content) => new TextDisplayBuilder().setContent(content);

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
  const box = new ContainerBuilder(); // no accent colour: colourless

  const head = `**${title}**` + (sub ? `\n-# ${sub}` : "");
  if (art) {
    box.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(text(head))
        .setThumbnailAccessory((t) => t.setURL(art)),
    );
  } else {
    box.addTextDisplayComponents(text(head));
  }

  for (const line of lines) box.addTextDisplayComponents(text(line));

  if (image) {
    const item = new MediaGalleryItemBuilder().setURL(image);
    if (alt) item.setDescription(alt);
    box.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(item));
  }

  if (footer) box.addTextDisplayComponents(text(`-# ${footer}`));

  if (rows.length) {
    box.addSeparatorComponents(new SeparatorBuilder());
    box.addActionRowComponents(...rows);
  }

  return { components: [box], flags: V2, allowedMentions: NO_PINGS };
}

/** A plain one-line reply that cannot ping. */
export function say(content) {
  return { content, allowedMentions: NO_PINGS };
}
