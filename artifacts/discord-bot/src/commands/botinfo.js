import { SlashCommandBuilder, version as discordJsVersion } from "discord.js";
import { bannerFile } from "../ui/banner.js";
import { button, buttons, dim, picture, rule, section, text, view } from "../ui/kit.js";

const SUPPORT_LINK = "https://discord.gg/9zB8bdmCj7";
const YOUTUBE_LINK = "https://youtu.be/ysb3arIht0M?si=4t69-TsHYjkgzd3f";
const BANNER_NAME = "nilou-about.png";

export const data = new SlashCommandBuilder()
  .setName("botinfo")
  .setDescription("Learn about Nilou and her story");

/** 93784 seconds -> "1d 2h", 3700 -> "1h 1m", 59 -> "59s" */
export function uptimeText(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

/** The message, built from plain numbers so it can be tested without Discord. */
export function botinfoMessage({ name = "Nilou", tag = "Hydro dancer", avatar, servers, members, ping, uptime }) {
  const banner = bannerFile(
    { kicker: "About", title: "Nilou", sub: "Dancer of the Zubayr Theater" },
    BANNER_NAME,
  );
  const stats = [
    `${servers.toLocaleString("en-US")} servers`,
    `${members.toLocaleString("en-US")} members`,
    ping >= 0 ? `${ping} ms` : null,
    `up ${uptimeText(uptime)}`,
  ].filter(Boolean);

  return view(
    [
      picture(`attachment://${BANNER_NAME}`, "Nilou, dancer of the Zubayr Theater"),
      section(`**${name}**\n${dim(tag)}`, { art: avatar }),
      text(
        "A graceful dancer from the Zubayr Theater of Sumeru, whose performances move even the gods. " +
          "She now serves as your server's guardian: keeping order, welcoming new members and watching over the stage.",
      ),
      text(dim(stats.join(" · "))),
      rule(),
      buttons(
        button({ url: SUPPORT_LINK, label: "Support" }),
        button({ url: YOUTUBE_LINK, label: "YouTube", emoji: "▶️" }),
      ),
      text(dim(`Made with love by soda · discord.js ${discordJsVersion}`)),
    ],
    { files: [banner] },
  );
}

export async function execute(interaction) {
  const client = interaction.client;
  await interaction.reply(
    botinfoMessage({
      name: client.user.displayName ?? client.user.username,
      tag: client.user.tag,
      avatar: client.user.displayAvatarURL({ size: 256, extension: "png" }),
      servers: client.guilds.cache.size,
      members: client.guilds.cache.reduce((sum, g) => sum + g.memberCount, 0),
      ping: client.ws.ping,
      uptime: process.uptime(),
    }),
  );
}
