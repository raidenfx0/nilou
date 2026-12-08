/**
 * Handles the buttons on the Now Performing card (customIds "mp:*").
 * Anyone can peek at the queue; steering the music needs the bot's voice channel.
 */
import { buildQueueEmbed, createPlayerControls, updateVoiceStatus } from "../commands/music.js";

const NEXT_LOOP = { none: "queue", queue: "track", track: "none" };

export const MUSIC_BUTTON_PREFIX = "mp:";

export async function handleMusicButton(interaction) {
  const action = interaction.customId.slice(MUSIC_BUTTON_PREFIX.length);
  const { client } = interaction;
  const player = client.manager?.players.get(interaction.guildId);

  if (!player) {
    return interaction.reply({ content: "🌸 ✦ The stage is silent.", ephemeral: true });
  }

  if (action === "queue") {
    const { embed } = buildQueueEmbed(player, interaction.guild?.name ?? "this server", 0);
    return interaction.reply({ embeds: [embed], ephemeral: true });
  }

  if (interaction.member?.voice?.channelId !== player.voiceId) {
    return interaction.reply({
      content: `🌸 ✦ Join <#${player.voiceId}> to use the controls.`,
      ephemeral: true,
    });
  }

  switch (action) {
    case "toggle":
      player.pause(!player.paused);
      updateVoiceStatus(player, client);
      return interaction.update({ components: [createPlayerControls(player)] });

    case "skip":
      if (!player.queue.current) {
        return interaction.reply({ content: "🌸 ✦ Nothing is playing.", ephemeral: true });
      }
      player.skip();
      return interaction.reply({ content: "⏭️ ✦ Skipped.", ephemeral: true });

    case "loop":
      player.setLoop(NEXT_LOOP[player.loop] ?? "none");
      return interaction.update({ components: [createPlayerControls(player)] });

    case "stop":
      await updateVoiceStatus(player, client, true);
      await player.destroy();
      return interaction.update({ components: [] });

    default:
      return interaction.reply({ content: "🌸 ✦ Unknown control.", ephemeral: true });
  }
}
