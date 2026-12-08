import {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
} from "discord.js";
import { NILOU_RED } from "../theme.js";
import { getEmojiString } from "../utils/emojiCache.js";
import { explainEmptySearch } from "../utils/lavalinkSupervisor.js";
import { youtubeFallbackQuery } from "../utils/youtubeFallback.js";
import { recordMusicPlay as dbRecordMusicPlay, getUserPlayStats, getGuildPlayStats } from "../db/index.js";
import { clearIdleLeave, scheduleIdleLeave } from "../utils/musicSession.js";

const LOOP_LABEL = { none: "Off", track: "Track", queue: "Queue" };
export const QUEUE_PAGE_SIZE = 10;

/** 83000 -> "1:23", 3723000 -> "1:02:03" */
export function formatTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const ss = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function progressBar(positionMs, lengthMs, size = 14) {
  if (!lengthMs || lengthMs <= 0) return "";
  const ratio = Math.min(Math.max(positionMs / lengthMs, 0), 1);
  const marker = Math.min(Math.round(ratio * (size - 1)), size - 1);
  return Array.from({ length: size }, (_, i) => (i === marker ? "🔘" : "▬")).join("");
}

/**
 * Now Performing card: title, artist, progress, requester, loop/autoplay state
 * and thumbnail. `title`/`artist` let callers pass enriched metadata.
 */
export function createNowPlayingEmbed(player, track = player?.queue?.current, { title, artist, progress = true } = {}) {
  if (!track) return null;
  const name = title || track.title;
  const by = artist || track.author || "Unknown";
  const link = track.uri ? `[${name}](${track.uri})` : name;
  const length = track.length || 0;

  let timeline = "";
  if (track.isStream) timeline = "🔴 **LIVE**";
  else if (length > 0) {
    timeline = progress
      ? `\`${formatTime(player.position)}\` ${progressBar(player.position, length)} \`${formatTime(length)}\``
      : `\`${formatTime(length)}\``;
  }

  const embed = new EmbedBuilder()
    .setColor(NILOU_RED)
    .setTitle("🌸 Now Performing")
    .setDescription(`**${link}** — ${by}${timeline ? `\n${timeline}` : ""}`)
    .addFields(
      { name: "Requested by", value: track.requester?.username || "Audience", inline: true },
      { name: "Loop", value: LOOP_LABEL[player.loop] ?? "Off", inline: true },
      { name: "Autoplay", value: player.data?.get("autoplay") ? "On" : "Off", inline: true },
    );
  if (track.thumbnail) embed.setThumbnail(track.thumbnail);
  return embed;
}

/** Button row for the now-playing card. Clicks are handled in utils/musicControls.js. */
export function createPlayerControls(player) {
  const loop = player.loop ?? "none";
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("mp:toggle").setEmoji(player.paused ? "▶️" : "⏸️").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("mp:skip").setEmoji("⏭️").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("mp:loop")
      .setEmoji(loop === "track" ? "🔂" : "🔁")
      .setStyle(loop === "none" ? ButtonStyle.Secondary : ButtonStyle.Success),
    new ButtonBuilder().setCustomId("mp:queue").setEmoji("📜").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("mp:stop").setEmoji("⏹️").setStyle(ButtonStyle.Danger),
  );
}

/** One page of the queue, with per-track and total durations. */
export function buildQueueEmbed(player, guildName, page = 0) {
  const tracks = [...player.queue]; // plain array: avoids KazagumoQueue's species constructor in slice()
  const current = player.queue.current;
  const totalPages = Math.max(1, Math.ceil(tracks.length / QUEUE_PAGE_SIZE));
  const p = Math.min(Math.max(page, 0), totalPages - 1);
  const start = p * QUEUE_PAGE_SIZE;

  const list = tracks
    .slice(start, start + QUEUE_PAGE_SIZE)
    .map((t, i) => `\`${start + i + 1}.\` **${t.title.substring(0, 45)}** \`${t.isStream ? "LIVE" : formatTime(t.length)}\`\n└ *${t.author || "Unknown"}*`)
    .join("\n\n");
  const totalMs = tracks.reduce((n, t) => n + (t.isStream ? 0 : t.length || 0), 0);

  const embed = new EmbedBuilder()
    .setColor(NILOU_RED)
    .setTitle(`📜 ✦ Theater Program: ${guildName}`)
    .setDescription(
      `**Performing:**\n${current ? `**${current.title}**` : "None"}\n\n**Upcoming:**\n${list || "_No more acts..._"}`,
    )
    .setFooter({ text: `Page ${p + 1} of ${totalPages} · ${tracks.length} queued · ${formatTime(totalMs)} total` });
  return { embed, totalPages, page: p };
}

/**
 * Updates or Clears the Voice Channel Status
 */
export async function updateVoiceStatus(player, client, clear = false, track = null) {
  try {
    const channelId = player.voiceId;
    if (!channelId) return;

    let status = "";
    if (!clear) {
      const currentTrack = track || player.queue.current;
      const isPlaying = player.playing && !player.paused;
      const playEmoji = getEmojiString("playbutton") || "▶️";
      const pauseEmoji = getEmojiString("pausebutton") || "⏸️";
      const emoji = isPlaying ? playEmoji : pauseEmoji;
      if (currentTrack) {
        const title = currentTrack.title.substring(0, 450);
        status = `${emoji} ${title}`.substring(0, 490);
      }
    }

    await client.rest.put(`/channels/${channelId}/voice-status`, {
      body: { status: status },
    });
  } catch (err) {
    console.error("❌ Voice status update failed:", err.message || err);
  }
}

export async function recordMusicPlay(userId, guildId, trackTitle, trackUri, artist, duration) {
  try {
    await dbRecordMusicPlay(userId, guildId, trackTitle, trackUri, artist, duration);
  } catch (err) {
    console.error("❌ Music play record failed:", err.message);
  }
}

export const data = new SlashCommandBuilder()
  .setName("music")
  .setDescription("Nilou's Grand Theater Musical Performance System")
  .addSubcommand((sub) =>
    sub
      .setName("play")
      .setDescription("Start a beautiful performance")
      .addStringOption((opt) =>
        opt
          .setName("query")
          .setDescription("Song name, Spotify/YT link, or Playlist")
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName("type")
          .setDescription("Preferred source")
          .addChoices(
            { name: "YouTube Music", value: "youtube_music" },
            { name: "YouTube", value: "youtube" },
            { name: "SoundCloud", value: "soundcloud" },
            { name: "Spotify", value: "spsearch" },
          ),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("insert")
      .setDescription("Add a melody to the absolute top of the program")
      .addStringOption((opt) =>
        opt
          .setName("query")
          .setDescription("The song name or link")
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("move")
      .setDescription("Move a melody to a new position")
      .addIntegerOption((opt) =>
        opt
          .setName("from")
          .setDescription("Current position")
          .setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt.setName("to").setDescription("New position").setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("remove")
      .setDescription("Remove a melody from the program")
      .addIntegerOption((opt) =>
        opt
          .setName("position")
          .setDescription("The song number to remove")
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName("join").setDescription("Invite Nilou to the stage"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("leave")
      .setDescription("Ask Nilou to take a final bow and exit"),
  )
  .addSubcommand((sub) =>
    sub.setName("pause").setDescription("Pause the current dance"),
  )
  .addSubcommand((sub) =>
    sub.setName("resume").setDescription("Continue the performance"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("stop")
      .setDescription("End the performance and clear the program"),
  )
  .addSubcommand((sub) =>
    sub.setName("skip").setDescription("Move gracefully to the next melody"),
  )
  .addSubcommand((sub) =>
    sub.setName("previous").setDescription("Return to the previous melody"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("skipto")
      .setDescription("Jump to a specific song in the program")
      .addIntegerOption((opt) =>
        opt
          .setName("position")
          .setDescription("The song number in queue")
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("seek")
      .setDescription("Shift to a specific time in the song")
      .addIntegerOption((opt) =>
        opt
          .setName("seconds")
          .setDescription("Time in seconds")
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName("queue").setDescription("View the theater's musical program"),
  )
  .addSubcommand((sub) =>
    sub.setName("nowplaying").setDescription("Details of the current dance"),
  )
  .addSubcommand((sub) =>
    sub.setName("shuffle").setDescription("Rearrange upcoming melodies"),
  )
  .addSubcommand((sub) =>
    sub.setName("clear").setDescription("Empty the upcoming program list"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("volume")
      .setDescription("Adjust the theater's acoustics")
      .addIntegerOption((opt) =>
        opt
          .setName("percent")
          .setDescription("Volume (0-100)")
          .setRequired(true)
          .setMinValue(0)
          .setMaxValue(100),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("loop")
      .setDescription("Set the repeat mode")
      .addStringOption((opt) =>
        opt
          .setName("mode")
          .setDescription("Repeat type")
          .setRequired(true)
          .addChoices(
            { name: "None", value: "none" },
            { name: "Track", value: "track" },
            { name: "Queue", value: "queue" },
          ),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("autoplay")
      .setDescription("Let the theater choose the next melodies"),
  )
  .addSubcommand((sub) =>
    sub.setName("247").setDescription("Keep Nilou on stage indefinitely"),
  )
  .addSubcommand((sub) =>
    sub.setName("stats").setDescription("Your music listening stats")
  )
  .addSubcommand((sub) =>
    sub.setName("toptracks").setDescription("Top tracks in this server")
  );

export async function execute(interaction) {
  const { options, member, guild, channel, client } = interaction;
  const voiceChannel = member.voice.channel;
  const manager = client.manager;

  if (!manager)
    return interaction.reply({
      content: "🌸 ✦ Audio engine offline!",
      ephemeral: true,
    });

  const subcommand = options.getSubcommand();
  if (!voiceChannel && !["queue", "nowplaying", "stats", "toptracks"].includes(subcommand)) {
    return interaction.reply({
      content: "🌸 ✦ Please join a voice channel first!",
      ephemeral: true,
    });
  }

  await interaction.deferReply();

  try {
    let player = manager.players.get(guild.id);
    const needsPlayer = [
      "pause",
      "resume",
      "skip",
      "previous",
      "stop",
      "queue",
      "nowplaying",
      "shuffle",
      "clear",
      "volume",
      "loop",
      "leave",
      "skipto",
      "seek",
      "move",
      "remove",
      "autoplay",
      "247",
    ];

    if (needsPlayer.includes(subcommand) && !player) {
      return interaction.editReply(
        "🌸 ✦ The stage is silent. Start a performance first!",
      );
    }

    // Only people in the bot's voice channel may steer the performance.
    const infoOnly = ["queue", "nowplaying", "stats", "toptracks"];
    if (player?.voiceId && voiceChannel && !infoOnly.includes(subcommand) && voiceChannel.id !== player.voiceId) {
      return interaction.editReply(
        `🌸 ✦ I'm performing in <#${player.voiceId}>. Join that channel to control the music!`,
      );
    }

    switch (subcommand) {
      case "join": {
        if (!player) {
          player = await manager.createPlayer({
            guildId: guild.id,
            voiceId: voiceChannel.id,
            textId: channel.id,
            deaf: true,
            volume: 100,
          });
          return interaction.editReply("🌸 ✦ I have arrived on stage!");
        }
        return interaction.editReply("🌸 ✦ I am already here.");
      }

      case "play":
      case "insert": {
        const query = options.getString("query");
        const type = options.getString("type") || "youtube_music";

        if (!player) {
          player = await manager.createPlayer({
            guildId: guild.id,
            voiceId: voiceChannel.id,
            textId: channel.id,
            deaf: true,
            volume: 100,
          });
        }

        let usedQuery = query;
        let usedType = type;

        // Kazagumo only understands youtube / youtube_music / soundcloud as `engine`
        // (anything else silently became a YouTube search), so Spotify via LavaSrc
        // has to be requested with a raw search prefix instead.
        let result = await manager.search(
          query,
          type === "spsearch"
            ? { requester: member.user, source: "spsearch:" }
            : { requester: member.user, engine: type },
        );
        if (!result?.tracks?.length && type === "spsearch") {
          // The connected Lavalink node may not have LavaSrc - fall back rather than fail.
          usedType = "youtube_music";
          result = await manager.search(query, { requester: member.user, engine: usedType });
        }

        console.log(`🔎 [Music] search "${query}" (engine=${type}, node=${player.shoukaku?.node?.name || "unknown"}) -> ${result?.tracks?.length || 0} tracks (${result?.type || result?.loadType || "none"})`);

        if (!result?.tracks?.length) {
          // A pasted YouTube link can fail (YouTube answers a datacenter IP with 403 when
          // Lavalink reads the video) while a text search still works. Log why, then
          // search for the video's title instead.
          const fallback = await youtubeFallbackQuery(query);
          if (fallback) {
            explainEmptySearch(player.shoukaku?.node, query, type);
            usedQuery = fallback;
            usedType = "youtube_music";
            result = await manager.search(fallback, {
              requester: member.user,
              engine: usedType,
            });
            console.log(`🔁 [Music] YouTube link could not be loaded; searched "${fallback}" instead (engine=${usedType}) -> ${result?.tracks?.length || 0} tracks`);
          }
        }

        if (!result?.tracks?.length) {
          // Logs Lavalink's real loadType / error (e.g. YouTube blocking) to the bot console.
          explainEmptySearch(player.shoukaku?.node, usedQuery, usedType);
          return interaction.editReply("🌸 ✦ No melody found.");
        }

        if (
          result.type === "PLAYLIST" ||
          result.loadType === "PLAYLIST_LOADED"
        ) {
          player.queue.add(result.tracks);
          if (!player.playing && !player.paused) {
            await player.play();
            updateVoiceStatus(player, client);
          }
          return interaction.editReply({
            embeds: [
              new EmbedBuilder()
                .setColor(NILOU_RED)
                .setDescription(
                  `✨ ✦ Added **${result.tracks.length}** songs from playlist **${result.playlistName || "Unknown"}**!`,
                ),
            ],
          });
        }

        const track = result.tracks[0];
        const isStarting = !player.playing && !player.paused;

        if (subcommand === "insert") {
          player.queue.unshift
            ? player.queue.unshift(track)
            : player.queue.add(track, 0);
        } else {
          player.queue.add(track);
        }

        if (isStarting) {
          await player.play();
          updateVoiceStatus(player, client);
          // The rich Now Performing card (with controls) is posted by the playerStart handler.
          return interaction.editReply({
            embeds: [
              new EmbedBuilder()
                .setColor(NILOU_RED)
                .setDescription(`🎵 ✦ Starting: **[${track.title}](${track.uri})**`),
            ],
          });
        }

        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(
                subcommand === "insert"
                  ? `✨ ✦ **High Priority:** Added **[${track.title}](${track.uri})** to the very top of the program!`
                  : `🎵 ✦ Added: **[${track.title}](${track.uri})** to the program.`,
              ),
          ],
        });
      }

      case "move": {
        const from = options.getInteger("from") - 1;
        const to = options.getInteger("to") - 1;

        if (
          from < 0 ||
          from >= player.queue.length ||
          to < 0 ||
          to >= player.queue.length
        ) {
          return interaction.editReply(
            "🌸 ✦ Invalid positions. Please check the current program order.",
          );
        }

        const track = player.queue[from];
        player.queue.splice(from, 1);
        player.queue.splice(to, 0, track);

        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(
                `✨ ✦ Repositioned **${track.title}** to spot **#${to + 1}** in the program.`,
              ),
          ],
        });
      }

      case "remove": {
        const pos = options.getInteger("position") - 1;
        if (pos < 0 || pos >= player.queue.length)
          return interaction.editReply("🌸 ✦ Invalid position.");

        const removed = player.queue[pos];
        player.queue.splice(pos, 1);
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(
                `🗑️ ✦ Removed **${removed.title}** from the program.`,
              ),
          ],
        });
      }

      case "shuffle": {
        if (!player.queue.length)
          return interaction.editReply(
            "🌸 ✦ Not enough melodies to rearrange.",
          );
        for (let i = player.queue.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [player.queue[i], player.queue[j]] = [
            player.queue[j],
            player.queue[i],
          ];
        }
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(
                "🔀 ✦ The upcoming program has been beautifully rearranged!",
              ),
          ],
        });
      }

      case "clear": {
        player.queue.clear();
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription("🧹 ✦ The upcoming list is now clean."),
          ],
        });
      }

      case "skipto": {
        const pos = options.getInteger("position") - 1;
        if (pos < 0 || pos >= player.queue.length)
          return interaction.editReply("🌸 ✦ Invalid position.");

        player.queue.splice(0, pos);
        player.skip();
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(`⏭️ ✦ Jumping ahead to act **#${pos + 1}**!`),
          ],
        });
      }

      case "seek": {
        const seconds = options.getInteger("seconds");
        const track = player.queue.current;
        if (!track) return interaction.editReply("🌸 ✦ Nothing is playing.");
        if (track.isStream || track.isSeekable === false)
          return interaction.editReply("🌸 ✦ This melody can't be seeked.");
        const ms = Math.max(0, seconds) * 1000;
        if (ms >= (track.length ?? 0))
          return interaction.editReply(
            "🌸 ✦ You cannot seek past the end of the melody!",
          );
        await player.seek(ms);
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(
                `⏩ ✦ Shifted performance to \`${formatTime(ms)}\`.`,
              ),
          ],
        });
      }

      case "nowplaying": {
        const embed = createNowPlayingEmbed(player);
        return interaction.editReply({
          embeds: [
            embed ||
              new EmbedBuilder()
                .setColor(NILOU_RED)
                .setDescription("🌸 ✦ Stage is silent."),
          ],
          components: embed ? [createPlayerControls(player)] : [],
        });
      }

      case "queue": {
        const tracks = player.queue;
        const current = player.queue.current;
        if (!tracks.length && !current)
          return interaction.editReply("🌸 ✦ Program is empty.");

        let page = 0;
        const { embed: firstEmbed, totalPages } = buildQueueEmbed(player, guild.name, 0);
        const generateEmbed = (p) => buildQueueEmbed(player, guild.name, p).embed;

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId("first")
            .setLabel("⏮")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true),
          new ButtonBuilder()
            .setCustomId("prev")
            .setLabel("◀")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true),
          new ButtonBuilder()
            .setCustomId("next")
            .setLabel("▶")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(totalPages <= 1),
          new ButtonBuilder()
            .setCustomId("last")
            .setLabel("⏭")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(totalPages <= 1),
        );

        const msg = await interaction.editReply({
          embeds: [firstEmbed],
          components: totalPages > 1 ? [row] : [],
        });
        if (totalPages <= 1) return;

        const collector = msg.createMessageComponentCollector({
          componentType: ComponentType.Button,
          time: 60000,
        });
        collector.on("collect", async (i) => {
          if (i.user.id !== interaction.user.id)
            return i.reply({ content: "🌸 ✦ Not for you!", ephemeral: true });
          if (i.customId === "first") page = 0;
          else if (i.customId === "prev") page--;
          else if (i.customId === "next") page++;
          else if (i.customId === "last") page = totalPages - 1;

          row.components[0].setDisabled(page === 0);
          row.components[1].setDisabled(page === 0);
          row.components[2].setDisabled(page >= totalPages - 1);
          row.components[3].setDisabled(page >= totalPages - 1);
          await i.update({ embeds: [generateEmbed(page)], components: [row] });
        });
        return;
      }

      case "skip": {
        if (!player.queue.current)
          return interaction.editReply("🌸 ✦ Nothing is playing.");
        player.skip();
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription("⏭️ ✦ Skipping to the next dance move."),
          ],
        });
      }

      case "previous": {
        // queue.previous is a list (most recent first); take only the latest one.
        const prev = player.getPrevious(true);
        if (!prev)
          return interaction.editReply("🌸 ✦ No previous melody found.");
        player.queue.unshift(prev);
        player.skip();
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription("⏪ ✦ Returning to the previous melody."),
          ],
        });
      }

      case "autoplay": {
        const current = player.data.get("autoplay") || false;
        player.data.set("autoplay", !current);
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(
                !current
                  ? "✨ ✦ **Autoplay Enabled.** The theater will now choose the next melodies!"
                  : "🔇 ✦ **Autoplay Disabled.**",
              ),
          ],
        });
      }

      case "stop":
      case "leave":
        await updateVoiceStatus(player, client, true);
        player.destroy();
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(
                "🛑 ✦ The theater has closed. Thank you for watching!",
              ),
          ],
        });

      case "pause":
        player.pause(true);
        updateVoiceStatus(player, client);
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(
                "⏸️ ✦ Intermission starts now. The music is paused.",
              ),
          ],
        });

      case "resume":
        player.pause(false);
        updateVoiceStatus(player, client);
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription("▶️ ✦ Let the performance continue!"),
          ],
        });

      case "volume": {
        const vol = options.getInteger("percent");
        player.setVolume(vol);
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(`🔊 ✦ Acoustics adjusted to **${vol}%**.`),
          ],
        });
      }

      case "loop": {
        const mode = options.getString("mode");
        player.setLoop(mode);
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(`🔁 ✦ Loop mode: **${mode.toUpperCase()}**.`),
          ],
        });
      }

      case "247": {
        const current = player.data.get("247") || false;
        player.data.set("247", !current);
        if (!current) clearIdleLeave(player);
        else if (!player.playing && !player.queue.current) scheduleIdleLeave(client, player);
        return interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor(NILOU_RED)
              .setDescription(
                !current
                  ? "🏠 ✦ **24/7 Mode Enabled.** I'll stay on stage indefinitely."
                  : "👋 ✦ **24/7 Mode Disabled.**",
              ),
          ],
        });
      }

      case "stats": {
        const stats = await getUserPlayStats(member.user.id, guild.id, 10);
        const embed = new EmbedBuilder()
          .setColor(NILOU_RED)
          .setTitle("🎵 ✦ Your Music Stats")
          .setDescription(
            `Total plays: **${stats.total}**\n\n` +
            (stats.top.length > 0
              ? `**Top tracks:**\n${stats.top.map((t, i) => `${i + 1}. ${t.track_title} — ${t.plays} play${t.plays > 1 ? "s" : ""}`).join("\n")}`
              : "No plays recorded yet! Start a performance with `/music play`~")
          )
          .setFooter({ text: "FM Bot-style tracking ✦ Nilou Grand Theater" });
        return interaction.editReply({ embeds: [embed] });
      }

      case "toptracks": {
        const stats = await getGuildPlayStats(guild.id, 10);
        const embed = new EmbedBuilder()
          .setColor(NILOU_RED)
          .setTitle("🎵 ✦ Server Top Tracks")
          .setDescription(
            `Total plays: **${stats.total}**\n\n` +
            (stats.top.length > 0
              ? `**Top tracks:**\n${stats.top.map((t, i) => `${i + 1}. ${t.track_title} — ${t.plays} plays · ${t.unique_listeners} listener${t.unique_listeners > 1 ? "s" : ""}`).join("\n")}`
              : "No plays recorded yet! Start a performance with `/music play`~")
          )
          .setFooter({ text: "FM Bot-style tracking ✦ Nilou Grand Theater" });
        return interaction.editReply({ embeds: [embed] });
      }

      default:
        return interaction.editReply("🌸 ✦ Move not recognized.");
    }
  } catch (err) {
    console.error(err);
    return interaction.editReply("🌸 ✦ A theater error occurred.");
  }
}
