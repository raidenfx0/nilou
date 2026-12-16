/** Discord payloads for the dance battle: buttons, embeds and the queue message. */
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";
import { NILOU_RED } from "../../theme.js";
import { MOVES, MOVE_INFO } from "./engine.js";

export const BUTTON_PREFIX = "bt:";

export function moveRow(battleId, disabled = false) {
  return new ActionRowBuilder().addComponents(
    MOVES.map((m) => new ButtonBuilder()
      .setCustomId(`${BUTTON_PREFIX}${battleId}:${m}`)
      .setLabel(MOVE_INFO[m].label)
      .setEmoji(MOVE_INFO[m].emoji)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled)),
  );
}

const stakeText = (stake) => (stake > 0 ? `💠 **${stake.toLocaleString()}** stake` : "friendly match");

export function header(battle) {
  const { a, b } = battle.sides;
  return `⚔️ **${a.name}** vs **${b.name}** · ${stakeText(battle.stake)}`;
}

/**
 * The live battle message. `png` is the rendered card. `lines` go under the image as small text.
 * While a round is open the move buttons are live; otherwise they are shown disabled.
 */
export function battlePayload(battle, png, { lines = [], buttons = "off", final = false } = {}) {
  const embed = new EmbedBuilder()
    .setColor(NILOU_RED)
    .setImage("attachment://battle.png");
  if (lines.length) embed.setDescription(lines.join("\n"));
  return {
    content: header(battle),
    embeds: [embed],
    files: [new AttachmentBuilder(png, { name: "battle.png", description: "The dance battle so far" })],
    attachments: [],                                     // replace the previous image instead of stacking them
    components: final ? [] : [moveRow(battle.id, buttons !== "on")],
    allowedMentions: { parse: [] },
  };
}

/** Just the text above the image (cheap to edit when someone locks in a move). */
export function statusContent(battle, status) {
  return `${header(battle)}\n${status}`;
}

export function queuePayload({ stake, name, expiresAtMs }) {
  const embed = new EmbedBuilder()
    .setColor(NILOU_RED)
    .setTitle("✦ Looking for a dance partner… 🌸")
    .setDescription(
      `**${name}** is on the stage, ${stake > 0 ? `with **${stake.toLocaleString()}** 💠 on the line` : "for a friendly match"}.\n` +
      `-# Dancers from any server can join. Search ends <t:${Math.ceil(expiresAtMs / 1000)}:R>.`,
    );
  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${BUTTON_PREFIX}cancel`).setLabel("Cancel").setStyle(ButtonStyle.Secondary),
    )],
  };
}

export function messagePayload(text) {
  return { content: text, embeds: [], files: [], attachments: [], components: [], allowedMentions: { parse: [] } };
}
