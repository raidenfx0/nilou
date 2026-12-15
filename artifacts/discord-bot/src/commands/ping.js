import { SlashCommandBuilder } from "discord.js";
import { card } from "../ui/kit.js";

export const data = new SlashCommandBuilder()
  .setName("ping")
  .setDescription("Check Nilou's heartbeat and latency");

const rate = (ms) => {
  if (!(ms >= 0)) return { dot: "⚪", word: "Unknown" };
  if (ms < 100) return { dot: "🟢", word: "Excellent" };
  if (ms < 200) return { dot: "🟡", word: "Good" };
  if (ms < 400) return { dot: "🟠", word: "Fair" };
  return { dot: "🔴", word: "Poor" };
};

const show = (ms) => (ms >= 0 ? `${ms} ms` : "–");

/** The finished card. Exported so it can be tested without Discord. */
export function pingCard(gateway, api) {
  const worst = Math.max(gateway >= 0 ? gateway : 0, api >= 0 ? api : 0);
  const overall = rate(gateway < 0 && api < 0 ? -1 : worst);
  return card({
    title: "🌸 Pong",
    sub: `Nilou's heartbeat · ${overall.dot} ${overall.word}`,
    lines: [`Gateway **${show(gateway)}**  ·  API **${show(api)}**`],
  });
}

export async function execute(interaction) {
  // Send a first card straight away; the time it takes to arrive is the API latency.
  const sent = await interaction.reply({
    ...card({ title: "🌸 Pong", sub: "measuring…" }),
    withResponse: true,
  });
  const api = sent.resource.message.createdTimestamp - interaction.createdTimestamp;
  await interaction.editReply(pingCard(interaction.client.ws.ping, api));
}
