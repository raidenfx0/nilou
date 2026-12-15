import { SlashCommandBuilder } from "discord.js";
import { commandIds, mention } from "../ui/commands.js";
import { card } from "../ui/kit.js";

export const data = new SlashCommandBuilder()
  .setName("about")
  .setDescription("About this bot's Genshin Impact features and data sources.");

const COMMANDS = ["register", "profile", "list", "build", "cv_calc", "top_artifacts"];

/** The message, given the command ids (or none) so it can be tested without Discord. */
export function aboutMessage(ids) {
  return card({
    title: "Genshin features",
    sub: "Player data, builds and Crit Value",
    art: "https://enka.network/ui/UI_AvatarIcon_Nilou.png",
    lines: [
      "Profiles, builds, artifact stats and showcase data come from [Enka.Network](https://enka.network).",
      "Crit Value is **Crit Rate × 2 + Crit DMG**, inspired by [Akasha.cv](https://akasha.cv).",
      COMMANDS.map((name) => mention(name, ids)).join("  ·  "),
    ],
    footer: "Game assets and data belong to HoYoverse. Not affiliated with or endorsed by HoYoverse.",
  });
}

export async function execute(interaction) {
  await interaction.reply(aboutMessage(await commandIds(interaction.client)));
}
