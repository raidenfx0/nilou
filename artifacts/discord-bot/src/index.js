import express from "express";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { createDashboard, securityHeaders } from "./dashboard/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// New dashboard (static, no build step). Falls back to the old built dashboard if it is missing.
const webRoot = path.resolve(__dirname, "../../nilou-web");
const legacyDashboardDist = path.resolve(__dirname, "../../dashboard/dist/public");
const staticRoot = () => (fs.existsSync(path.join(webRoot, "index.html")) ? webRoot : legacyDashboardDist);

const app = express();
app.disable("x-powered-by");
let handleDashboardRequest = null;

// /auth/* and /api/* go through the dashboard layer (Discord login + Manage Server checks).
app.use(async (req, res, next) => {
  const isDashboardPath = /^\/(api|bot-api|auth)(\/|\?|$)/.test(req.url);
  if (!isDashboardPath) return next();
  if (!handleDashboardRequest) {
    res.statusCode = 503;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: "Bot is starting up, please try again in a few seconds." }));
  }
  try {
    if (await handleDashboardRequest(req, res)) return;
  } catch (error) {
    console.error("Dashboard request failed:", error);
    if (!res.headersSent) res.statusCode = 500;
    return res.end();
  }
  next();
});

app.use(securityHeaders);

// Serve the dashboard's static files.
app.use((req, res, next) => {
  const root = staticRoot();
  if (fs.existsSync(root)) {
    return express.static(root, {
      index: false,
      setHeaders: (response, file) => {
        response.setHeader("Cache-Control", /\.(html|js|css)$/.test(file) ? "no-cache" : "public, max-age=3600");
      },
    })(req, res, next);
  }
  next();
});

// SPA fallback to index.html or keep-alive message
app.get("*", (req, res) => {
  const indexHtml = path.join(staticRoot(), "index.html");
  if (fs.existsSync(indexHtml)) {
    res.setHeader("Cache-Control", "no-cache");
    return res.sendFile(indexHtml);
  }
  res.send("🌸 Nilou Bot is running! (Dashboard will load here once built)");
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Keep-alive & Dashboard server is running on port ${PORT}`);
});

import {
  Client,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  Events,
  EmbedBuilder,
  ActivityType,
  ChannelType,
} from "discord.js";
import { createServer } from "http";
import { Connectors } from "shoukaku";
import { Kazagumo, Plugins } from "kazagumo";
import { selfHostedNode, shoukakuOptions, superviseLavalink } from "./utils/lavalinkSupervisor.js";

import { loadCommands } from "./handlers/commands.js";
import { loadEvents } from "./handlers/events.js";
import { scheduleTheaterDropsForGuild, startTheaterDropScheduler } from "./events/messageCreate.js";
import {
  tickets,
  ticketConfig,
  boosterConfigs,
  twitchSubscriberConfigs,
  afkUsers,
  stickyMessages,
  welcomeChannels,
  adminRoles,
  botStats,
  giveaways,
  modmailConfigs,
  modmailTickets,
  triggers,
  countdowns,
  pinnedCountdowns,
  loggingConfig,
  countingChannels,
  pendingDrops,
  dropChannels,
  dropSchedules,
  activityCounters,
  starboards,
  starboardEntries,
} from "./data/store.js";
import { NILOU_RED, NILOU_RED_DARK, FOOTER_MAIN, DIVIDER } from "./theme.js";
import { isAdmin } from "./utils/adminCheck.js";
import { buildCountdownEmbed } from "./commands/countdown.js";
import {
  openTicket,
  closeTicket,
  closeEmbed,
  getTicketDashboardConfig,
  publishTicketPanel,
  canManageTicket,
} from "./commands/ticket.js";
import { handleGiveawayButton, restoreGiveawayTimers } from "./commands/giveaway.js";
import { handleHelpSelect, handleHelpButton } from "./commands/help.js";
import {
  handleModmailMessage,
  handleModmailSelect,
  handleModmailCloseButton,
  getModmailDashboardConfig,
} from "./commands/modmail.js";
import { updateVoiceStatus, createNowPlayingEmbed, createPlayerControls } from "./commands/music.js";
import { scrobbler } from "./utils/scrobbler.js";
import { activityTracker } from "./utils/activityTracker.js";
import { startMotmScheduler } from "./utils/motmAward.js";
import { handleMotmModal } from "./commands/motm.js";
import { LASTFM_BUTTON_IDS, handleLastFmButton } from "./utils/lastfmLink.js";
import { handleBattleButton, manager as battleManager } from "./commands/battle.js";
import { BUTTON_PREFIX as BATTLE_PREFIX } from "./economy/battle/ui.js";
import { sweepStaleBattles } from "./economy/battle/store.js";
import { pruneLedger } from "./economy/core.js";
import { onShutdown } from "./utils/shutdown.js";
import { MUSIC_BUTTON_PREFIX, handleMusicButton } from "./utils/musicControls.js";
import { queueAutoplayTrack, scheduleIdleLeave, clearIdleLeave } from "./utils/musicSession.js";
import {
  hydrateStore,
  upsertTrigger,
  deleteTrigger,
  getAllWarnings,
  removeWarning,
  upsertGuildSettings,
  upsertModmailConfig,
  getLeaderboard,
  ensureTables,
  recordMusicPlay,
  pool,
} from "./db/index.js";

const TOKEN = process.env.DISCORD_BOT_TOKEN;
if (!TOKEN) {
  console.error("❌ DISCORD_BOT_TOKEN is not set.");
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates,
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
});

/**
 * Lavalink Configuration - self-hosted node first, then public fallback
 * Priority: your Render Lavalink (LAVALINK_HOST) alone → otherwise localhost + public fallbacks
 * See render-lavalink/README.md for the server and env vars.
 */
const remoteNode = selfHostedNode();
const selfHosted = remoteNode ?? {
  name: "Nilou Local",
  url: "localhost:2333",
  auth: process.env.LAVALINK_PASSWORD || "niloubot-lavalink-2026",
  secure: false,
};
const publicNodes = [
  {
    name: "AjieDev",
    url: "lava-v4.ajieblogs.eu.org:80",
    auth: "https://dsc.gg/ajidevserver",
    secure: false,
  },
  {
    name: "NexCloud Node",
    url: "n3.nexcloud.in:2026",
    auth: "nexcloud",
    secure: false
  },
  {
    name: "Serenetia",
    url: "lavalinkv4.serenetia.com:443",
    auth: "https://seretia.link/discord",
    secure: true,
  },
  {
    name: "lavalink-v4.triniumhost.com",
    url: "lavalink-v4.triniumhost.com:443",
    auth: "free",
    secure: true,
  }
];
const Nodes = remoteNode ? [remoteNode] : [selfHosted, ...publicNodes];

/**
 * Initialize Kazagumo (Lavalink Wrapper)
 */
client.manager = new Kazagumo({
  defaultSearchEngine: "youtube",
  plugins: [
    new Plugins.PlayerMoved(client),
  ],
  send: (guildId, payload) => {
    const guild = client.guilds.cache.get(guildId);
    if (guild) guild.shard.send(payload);
  }
}, new Connectors.DiscordJS(client), Nodes, shoukakuOptions(process.env, { preferNode: selfHosted.name }));

scrobbler.setClient(client);

// --- Lavalink Event Handling ---
// Installs the error / reconnecting / close / ready / disconnect listeners plus
// exponential-backoff reconnects, so a Lavalink restart or network drop never
// crashes the bot or needs a redeploy. The self-hosted node is retried forever.
superviseLavalink(client.manager.shoukaku, { persistent: [selfHosted.name] });

client.manager.on("playerStart", async (player, track) => {
  console.log(`🎵 [Lavalink:${player?.shoukaku?.node?.name || "unknown"}] playerStart: "${track?.title}" in guild ${player?.guildId}`);
  // Start the Last.fm tracker first so the scrobble timestamp is the real start time.
  scrobbler.onTrackStart(player, track).catch((err) =>
    console.error("❌ Scrobbler start failed:", err?.message || err));
  clearIdleLeave(player);
  player.data.set("_autoplayTries", 0);

  const channel = client.channels.cache.get(player.textId);
  const guildId = player?.guildId;
  const requester = track?.requester;
  const requesterId = requester?.id;

  // Build enriched embed
  let embedTitle = track.title;
  let embedArtist = track.author || "Unknown";

  // Try Spotify enrichment for linked users
  if (requesterId) {
    try {
      const { getMusicConnection } = await import("./db/index.js");
      const conn = await getMusicConnection(requesterId);
      if (conn?.spotify_access_token && conn.spotify_expires_at > Date.now()) {
        const { searchTrack } = await import("./utils/spotify.js");
        const spTrack = await searchTrack(`${track.title} ${track.author || ""}`, conn.spotify_access_token);
        if (spTrack) {
          embedArtist = spTrack.artists?.map(a => a.name).join(", ") || embedArtist;
          embedTitle = spTrack.name || embedTitle;
        }
      }
    } catch (e) {
      // non-fatal
    }
  }

  if (channel) {
    const np = createNowPlayingEmbed(player, track, { title: embedTitle, artist: embedArtist, progress: false });
    channel.send({ embeds: [np], components: [createPlayerControls(player)] }).catch(() => {});
  }

  // VC status
  updateVoiceStatus(player, client, false, track);

  // Record play
  if (requesterId && guildId) {
    recordMusicPlay(requesterId, guildId, track.title, track.uri, track.author, track.duration || track.length)
      .catch(err => console.error("❌ Music play record failed:", err.message));
  }
});

// Lavalink sends a player update every few seconds; the scrobbler uses it to measure listen time.
client.manager.on("playerUpdate", (player) => scrobbler.onPlayerUpdate(player));

client.manager.on("playerEnd", (player) => {
  updateVoiceStatus(player, client, true);
  scrobbler.onTrackEnd(player);
});

client.manager.on("playerEmpty", async (player) => {
  updateVoiceStatus(player, client, true);

  if (player.data.get("autoplay")) {
    // Give up after a few attempts that never reach playerStart (e.g. nodes down),
    // otherwise autoplay would hammer Last.fm and Lavalink in a loop.
    const tries = (player.data.get("_autoplayTries") ?? 0) + 1;
    player.data.set("_autoplayTries", tries);
    try {
      if (tries <= 3 && await queueAutoplayTrack(client, player)) return;
      client.channels.cache.get(player.textId)
        ?.send("🌸 ✦ Autoplay couldn't find anything new to perform.")
        .catch(() => {});
    } catch (err) {
      console.error("❌ Autoplay failed:", err?.message || err);
    }
  }

  scheduleIdleLeave(client, player);
});

client.manager.on("playerDestroy", (player) => clearIdleLeave(player));


// Keep source/playback failures visible. A playerStart event only means that
// Kazagumo accepted the track; it does not guarantee that an audio stream was
// successfully opened in the voice connection.
client.manager.on("playerResolveError", (player, track, message) => {
  console.error(
    `❌ Lavalink could not resolve "${track?.title || "unknown track"}" in guild ${player?.guildId || "unknown"}:`,
    message || "unknown resolve error",
  );
});

client.manager.on("playerException", (player, data) => {
  const detail = data?.exception?.message || data?.exception?.cause || data?.message || data || "unknown exception";
  console.error(
    `❌ Lavalink playback exception in guild ${player?.guildId || "unknown"}:`,
    detail,
  );
});

client.manager.on("playerStuck", (player, data) => {
  console.error(
    `❌ Lavalink playback stuck in guild ${player?.guildId || "unknown"}:`,
    data?.thresholdMs ? `stuck after ${data.thresholdMs}ms` : data || "unknown stuck event",
  );
});

client.manager.on("error", (name, error) => {
  console.error(`❌ Kazagumo Error on node ${name}:`, error);
});

// Load handlers
loadCommands(client);
loadEvents(client);

// ─── Raw DM handler ────────────────────────────────────────────────────────
// Discord.js v14 silently drops messageCreate for uncached DM channels even
// with Partials.Channel enabled. The raw gateway event always fires, so we
// intercept DM packets here, manually fetch the channel & message, and pass
// them to the modmail handler.
const _handledDmIds = new Set();
client.on("raw", async (packet) => {
  if (packet.t !== "MESSAGE_CREATE") return;
  const d = packet.d;
  if (d.guild_id) return;           // guild message — let messageCreate handle it
  if (d.author?.bot) return;        // ignore bot messages in DMs

  // Deduplicate: if messageCreate also fires for this message, skip
  if (_handledDmIds.has(d.id)) return;
  _handledDmIds.add(d.id);
  // Keep the set small — purge after 30 s
  setTimeout(() => _handledDmIds.delete(d.id), 30_000);

  console.log("[RAW DM] Handling DM via raw event", {
    author: d.author?.username,
    channelId: d.channel_id,
    content: (d.content || "").slice(0, 80),
  });

  try {
    // Resolve the DM channel and message into full discord.js objects
    const user = await client.users.fetch(d.author.id);
    const dmChannel = await user.createDM();
    const message = await dmChannel.messages.fetch(d.id);

    // Hand off to modmail (same path messageCreate used to take)
    const handled = await handleModmailMessage(message).catch((err) => {
      console.error("[RAW DM] ModMail handler error:", err);
      return false;
    });
    if (!handled) {
      console.log("[RAW DM] DM not handled by modmail (no config?).");
    }
  } catch (err) {
    console.error("[RAW DM] Failed to process DM:", err.message);
  }
});

const store = {
  afkUsers, stickyMessages, tickets, ticketConfig, giveaways, modmailConfigs, modmailTickets,
  triggers, countdowns, pinnedCountdowns, adminRoles, welcomeChannels,
  loggingConfig, countingChannels, starboards, starboardEntries, dropChannels,
  dropSchedules,
};

// Run migrations before hydration so newly-added columns exist when old
// persisted giveaways and activity rows are loaded.
const startupReady = ensureTables()
  .then(() => hydrateStore(store))
  .catch(err => console.error("❌ Database startup failed:", err));

const rest = new REST().setToken(TOKEN);

client.once(Events.ClientReady, async (readyClient) => {
  await startupReady;
  console.log(`✅ Logged in as ${readyClient.user.tag}`);
  readyClient.user.setPresence({
    status: "online",
    activities: [{
      name: "Dancing in the theater",
      type: ActivityType.Streaming,
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    }],
  });
  // Restore giveaway timers after restart (so active giveaways auto-end on time)
  restoreGiveawayTimers(readyClient);
  await startTheaterDropScheduler(readyClient);
  botStats.startTime = Date.now();
  scrobbler.startRetryLoop();

  // Member of the Month: start counting activity, and check for monthly awards.
  startupReady.then(() => {
    activityTracker.start(readyClient);
    startMotmScheduler(readyClient);
  }).catch((err) => console.error("❌ Member of the Month failed to start:", err?.message || err));

  // Dance battles: refund any stake left in escrow by a battle that was cut short (e.g. a restart),
  // now and every few minutes. Only battles stuck for 10+ minutes are touched, so live ones are safe.
  const sweep = () => sweepStaleBattles().then((n) => { if (n) console.log(`💃 Refunded ${n} stranded battle(s).`); }).catch((err) => console.error("❌ Battle sweep failed:", err?.message || err));
  startupReady.then(() => { void sweep(); setInterval(sweep, 5 * 60_000).unref(); });

  // Trim old audit-log rows (chat XP is the bulk of them) once at startup and every 6 hours.
  const prune = () => pruneLedger().then((r) => { if (r.chat + r.other) console.log(`🧹 Pruned ${r.chat + r.other} old ledger rows.`); }).catch((err) => console.error("❌ Ledger prune failed:", err?.message || err));
  startupReady.then(() => { void prune(); setInterval(prune, 6 * 60 * 60_000).unref(); });

  // Cache custom emojis from the main server
  const { initEmojiCache } = await import("./utils/emojiCache.js");
  await initEmojiCache(readyClient); 

  const commandsJson = [...client.commands.values()].map((cmd) => cmd.data.toJSON());
  const appId = readyClient.user.id;

  try {
    console.log(`🔄 Registering ${commandsJson.length} commands globally...`);
    await rest.put(Routes.applicationCommands(appId), { body: commandsJson });
    console.log(`✅ Global commands registered!`);

    const guilds = readyClient.guilds.cache;
    for (const [guildId, guild] of guilds) {
      try {
        const guildCmds = await guild.commands.fetch();
        if (guildCmds.size > 0) {
          await rest.put(Routes.applicationGuildCommands(appId, guildId), { body: [] });
          console.log(`🧹 Cleared duplicate guild commands for: ${guild.name}`);
        }
      } catch (err) {}
    }
  } catch (err) {
    console.error("❌ Failed to sync commands:", err.message);
  }
});

client.on(Events.GuildCreate, async (guild) => {
  console.log(`🌸 Joined new server: ${guild.name}. Using global commands.`);
  await scheduleTheaterDropsForGuild(guild);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isAutocomplete()) {
    const command = client.commands.get(interaction.commandName);
    if (command?.autocomplete) {
      try {
        await command.autocomplete(interaction);
      } catch {
        await interaction.respond([]).catch(() => {});
      }
    }
    return;
  }

  // Member of the Month setup modal (role / blacklist role / channel pickers).
  if (interaction.isModalSubmit() && interaction.customId.startsWith("motm:")) {
    try {
      await handleMotmModal(interaction);
    } catch (err) {
      console.error("❌ Member of the Month setup failed:", err?.stack || err);
      const msg = { content: "❌ Something went wrong saving that. Please try again.", ephemeral: true };
      if (interaction.replied || interaction.deferred) await interaction.followUp(msg).catch(() => {});
      else await interaction.reply(msg).catch(() => {});
    }
    return;
  }

  if (interaction.isStringSelectMenu() && interaction.customId === "help_category") {
    await handleHelpSelect(interaction);
    return;
  }
  if (interaction.isStringSelectMenu() && interaction.customId === "ticket:select") {
    const type = interaction.values[0];
    await interaction.deferReply({ ephemeral: true });
    const result = await openTicket({
      guild: interaction.guild,
      user: interaction.user,
      type,
      reason: "Opened via ticket panel",
    });
    await interaction.editReply({
      content: result.error
        ? `❌ ${result.error}`
        : `Your **${type}** ticket has been opened in ${result.channel}.`,
    });
    return;
  }
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith("modmail:")) {
    await handleModmailSelect(interaction);
    return;
  }

  if (interaction.isChatInputCommand()) {
    const command = client.commands.get(interaction.commandName);
    if (!command) return;
    try {
      await command.execute(interaction);
    } catch (err) {
      console.error(`Error in /${interaction.commandName}:`, err);
      const reply = {
        embeds: [
          new EmbedBuilder()
            .setColor(NILOU_RED_DARK)
            .setTitle("🌧️ This command needs another try")
            .setDescription(
              `I couldn't complete \`/${interaction.commandName}\` right now.\n\n` +
              "Please try again in a moment. If it keeps happening, let a server moderator know.",
            )
            .setFooter({ text: "Nilou Bot • Temporary command error" })
            .setTimestamp(),
        ],
        ephemeral: true,
      };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(reply).catch(() => {});
      } else {
        await interaction.reply(reply).catch(() => {});
      }
    }
    return;
  }

  if (interaction.isButton()) {
    const id = interaction.customId;

    if (id.startsWith("modmail:close:")) {
      await handleModmailCloseButton(interaction);
      return;
    }

    if (id === "btn_support" || id === "btn_appeal" || id === "btn_partnership" || id.startsWith("ticket:open:")) {
      const TYPE_MAP = {
        btn_support: "Support",
        btn_appeal: "Appeal",
        btn_partnership: "Partnership",
      };
      const type = id.startsWith("ticket:open:") ? id.slice("ticket:open:".length) : TYPE_MAP[id];

      await interaction.deferReply({ ephemeral: true });

      const result = await openTicket({
        guild: interaction.guild,
        user: interaction.user,
        type,
        reason: "Opened via panel",
      });

      if (result.error) {
        await interaction.editReply({ content: `❌ ${result.error}` });
      } else {
        await interaction.editReply({
          content: `🌸 Your **${type}** ticket has been opened in ${result.channel}!`,
        });
      }
      return;
    }

    if (id.startsWith("gw_enter:") || id.startsWith("gw_leave:") || id.startsWith("gw_participants:")) {
      await handleGiveawayButton(interaction);
      return;
    }

    if (id.startsWith("help_")) {
      await handleHelpButton(interaction);
      return;
    }

    if (id.startsWith(BATTLE_PREFIX)) {
      try {
        await handleBattleButton(interaction);
      } catch (err) {
        console.error(`❌ Battle button "${id}" failed:`, err?.stack || err);
        const msg = { content: "❌ Something went wrong with that move.", ephemeral: true };
        if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
        else await interaction.reply(msg).catch(() => {});
      }
      return;
    }

    if (LASTFM_BUTTON_IDS.includes(id) || id.startsWith(MUSIC_BUTTON_PREFIX)) {
      try {
        if (id.startsWith(MUSIC_BUTTON_PREFIX)) await handleMusicButton(interaction);
        else await handleLastFmButton(interaction);
      } catch (err) {
        console.error(`❌ Button "${id}" failed:`, err?.stack || err);
        const msg = { content: "❌ Something went wrong with that button.", ephemeral: true };
        if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
        else await interaction.reply(msg).catch(() => {});
      }
      return;
    }

    if (id === "connect_spotify") {
      const { getAuthUrl } = await import("../utils/spotify.js");
      const url = getAuthUrl(`${process.env.BASE_URL || "https://nilou-bot-dashboard.replit.app"}/spotify/callback`, interaction.user.id);
      await interaction.reply({
        content: `🎵 To connect Spotify, visit this link and authorize the bot:\n**${url}**\n\nAfter authorizing, your now-playing cards will show album art and rich metadata.`,
        ephemeral: true,
      });
      return;
    }

    if (id === "close_ticket" || id.startsWith("ticket_close:")) {
      const ticketId = `${interaction.guildId}:${interaction.channelId}`;
      const ticket = tickets.get(ticketId);

      if (!ticket || !ticket.open) {
        await interaction.reply({
          content: "❌ This ticket is already closed.",
          ephemeral: true,
        });
        return;
      }
      if (!canManageTicket(interaction.member, interaction.guildId, ticket)) {
        await interaction.reply({
          content: "❌ Only the ticket owner or configured ticket staff can close this.",
          ephemeral: true,
        });
        return;
      }

      await interaction.deferReply({ ephemeral: true });
      try {
        const closedTicket = await closeTicket(
          interaction.channel,
          ticket,
          ticketId,
          interaction.user,
          interaction.guild,
        );
        await interaction.channel.send({
          embeds: [closeEmbed(interaction.user, closedTicket, ticketConfig.get(interaction.guildId))],
          allowedMentions: { parse: [] },
        }).catch((error) => console.warn("Ticket close notice could not be posted:", error.message));
        await interaction.editReply({ content: "Ticket closed. The transcript has been saved." });
      } catch (error) {
        await interaction.editReply({
          content: `The ticket is still open because its transcript could not be saved: ${error.message}`,
        });
      }
      return;
    }
  }
});

// Render stops the bot with SIGTERM on every deploy: save anything held in memory before exiting.
// (One shared handler, so one feature finishing can't exit the process before another has saved.)
onShutdown(() => battleManager.shutdown(), "dance battles");            // give back stakes of battles in progress
onShutdown(() => activityTracker.flush(), "member of the month");       // buffered messages and voice time

client.login(TOKEN);

/**
 * HTTP API SERVER LOGIC
 */
const BOT_API_PORT = 4001;

function readBody(req) {
  if (req.body && typeof req.body === "object") {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      try {
        resolve(JSON.parse(data || "{}"));
      } catch {
        resolve({});
      }
    });
    req.on("error", reject);
  });
}

const isSnowflake = (value) => /^\d{17,20}$/.test(String(value || ""));
const textValue = (value, maxLength) => String(value ?? "").slice(0, maxLength);
const normalizeSupportEmbed = (value = {}) => {
  const embed = value || {};
  return {
    title: textValue(embed.title, 256),
    description: textValue(embed.description, 4000),
    color: /^#[0-9a-f]{6}$/i.test(embed.color || "") ? embed.color : "#E84057",
    footer: textValue(embed.footer, 2048),
    imageUrl: textValue(embed.imageUrl, 2048),
    thumbnailUrl: textValue(embed.thumbnailUrl, 2048),
  };
};
const hasSupportEmbedContent = (embed = {}) => Boolean(
  embed.title?.trim()
  || embed.description?.trim()
  || embed.footer?.trim()
  || embed.imageUrl?.trim()
  || embed.thumbnailUrl?.trim()
);

async function processApiRequest(req, res) {
  if (req.url?.startsWith("/bot-api")) {
    req.url = req.url.replace(/^\/bot-api/, "/api");
  }
  // Same-origin only: the dashboard layer (src/dashboard) authenticates every call before it gets here.
  res.setHeader("Content-Type", "application/json");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  const url = req.url?.split("?")[0];

  if (req.method === "GET") {
    if (url === "/api/support") {
      const configs = {};
      for (const guild of client.guilds.cache.values()) {
        configs[guild.id] = {
          ticket: getTicketDashboardConfig(guild.id),
          modmail: getModmailDashboardConfig(guild.id),
          boost: boosterConfigs.get(guild.id) || null,
          twitchSubscriber: twitchSubscriberConfigs.get(guild.id) || null,
        };
      }
      res.end(JSON.stringify({
        configs,
        tickets: [...tickets.values()],
        modmailTickets: [...modmailTickets.values()],
      }));
      return;
    }

    if (url === "/api/stats") {
      const uptime = Date.now() - botStats.startTime;
      const h = Math.floor(uptime / 3600000);
      const m = Math.floor((uptime % 3600000) / 60000);
      const s = Math.floor((uptime % 60000) / 1000);
      res.end(
        JSON.stringify({
          tag: client.user?.tag || "Nilou",
          status: client.isReady() ? "online" : "offline",
          uptime: `${h}h ${m}m ${s}s`,
          uptimeMs: uptime,
          guildCount: client.guilds.cache.size,
          ping: client.ws.ping,
        }),
      );
      return;
    }

    if (url === "/api/afk") {
      const list = [...afkUsers.entries()].map(([key, data]) => ({ key, ...data }));
      res.end(JSON.stringify(list));
      return;
    }

    if (url === "/api/tickets") {
      res.end(JSON.stringify([...tickets.values()]));
      return;
    }

    if (url === "/api/guilds") {
      const list = client.guilds.cache.map((g) => ({
        id: g.id,
        name: g.name,
        memberCount: g.memberCount,
        icon: g.iconURL(),
      }));
      res.end(JSON.stringify(list));
      return;
    }

    if (url.startsWith("/api/events/")) {
  const guildId = url.slice("/api/events/".length);
  const guild = await client.guilds.fetch(guildId).catch(() => null);

  if (!guild) {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "Server not found" }));
    return;
  }

  try {
    const scheduledEvents = await guild.scheduledEvents.fetch();

    res.end(JSON.stringify(
      [...scheduledEvents.values()].map((event) => ({
        id: event.id,
        name: event.name,
        description: event.description ?? "",
        startTime: event.scheduledStartAt?.toISOString() ?? null,
        endTime: event.scheduledEndAt?.toISOString() ?? null,
        status: event.status,
        url: `https://discord.com/events/${guild.id}/${event.id}`,
      })),
    ));
  } catch (error) {
    console.error("Could not fetch Discord events:", error);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Could not fetch Discord events" }));
  }

  return;
}

    if (url === "/api/giveaways") {
      res.end(
        JSON.stringify(
          [...giveaways.values()].map((g) => ({
            messageId: g.messageId,
            prize: g.prize,
            winnerCount: g.winnerCount,
            endTime: g.endTime,
            hostId: g.hostId,
            guildId: g.guildId,
            channelId: g.channelId,
            ended: g.ended,
            winners: g.winners || [],
          })),
        ),
      );
      return;
    }

    if (url === "/api/triggers") {
      const result = {};
      for (const [guildId, list] of triggers) {
        result[guildId] = list;
      }
      res.end(JSON.stringify(result));
      return;
    }

    if (url === "/api/countdowns") {
      const result = {};
      for (const [guildId, data] of countdowns) {
        const pinned = pinnedCountdowns.get(guildId);
        result[guildId] = { ...data, pinned: pinned || null };
      }
      res.end(JSON.stringify(result));
      return;
    }

    if (url === "/api/settings") {
      const settings = {};
      for (const [guildId] of client.guilds.cache) {
        settings[guildId] = {
          adminRole: adminRoles.get(guildId) || null,
          welcomeChannel: welcomeChannels.get(guildId) || null,
          ticketConfig: ticketConfig.get(guildId) || null,
          stickyCount: [...stickyMessages.keys()].filter((k) => k.startsWith(guildId)).length,
          afkCount: [...afkUsers.keys()].filter((k) => k.startsWith(guildId)).length,
          openTickets: [...tickets.values()].filter((t) => t.guildId === guildId && t.open).length,
        };
      }
      res.end(JSON.stringify(settings));
      return;
    }

    if (url === "/api/stickies") {
      const list = [];
      for (const [key, data] of stickyMessages) {
        const [guildId, channelId] = key.split(":");
        list.push({ guildId, channelId, ...data });
      }
      res.end(JSON.stringify(list));
      return;
    }

    if (url?.startsWith("/api/warns/")) {
      const guildId = url.split("/api/warns/")[1];
      if (!guildId) { res.statusCode = 400; res.end(JSON.stringify({ error: "guildId required" })); return; }
      try {
        const warns = await getAllWarnings(guildId);
        res.end(JSON.stringify(warns));
      } catch { res.end(JSON.stringify([])); }
      return;
    }

    if (url === "/api/logging") {
      const result = {};
      for (const [guildId, cfg] of loggingConfig) {
        result[guildId] = cfg;
      }
      res.end(JSON.stringify(result));
      return;
    }

    if (url === "/api/counting") {
      const result = {};
      for (const [guildId, cfg] of countingChannels) {
        result[guildId] = cfg;
      }
      res.end(JSON.stringify(result));
      return;
    }

    if (url === "/api/starboard") {
      const result = {};
      for (const [key, cfg] of starboards) {
        const guildId = key.split(":")[0];
        if (!result[guildId]) result[guildId] = [];
        result[guildId].push(cfg);
      }
      res.end(JSON.stringify(result));
      return;
    }

    if (url?.startsWith("/api/economy/leaderboard/")) {
      const guildId = url.split("/api/economy/leaderboard/")[1];
      if (!guildId) { res.statusCode = 400; res.end(JSON.stringify({ error: "guildId required" })); return; }
      try {
        const rows = await getLeaderboard("coins", 10);
        res.end(JSON.stringify(rows));
      } catch { res.end(JSON.stringify([])); }
      return;
    }
  }

  if (req.method === "POST") {
    const body = await readBody(req);

    if (url === "/api/support/config") {
      const {
        guildId,
        ticket: ticketInput,
        modmail: modmailInput,
        boost: boostInput,
        twitchSubscriber: twitchSubscriberInput,
      } = body;
      if (!guildId || (!ticketInput && !modmailInput && !boostInput && !twitchSubscriberInput)) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "guildId and support settings are required" }));
        return;
      }
      const guild = client.guilds.cache.get(guildId);
      if (!guild) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "Server not found" }));
        return;
      }

      try {
        if (ticketInput) {
          const options = Array.isArray(ticketInput.panelOptions)
            ? ticketInput.panelOptions.slice(0, 25).map((option) => ({
              key: textValue(option.key, 80).trim().toLowerCase(),
              label: textValue(option.label, 80).trim(),
              description: textValue(option.description || option.label, 100).trim(),
              emoji: textValue(option.emoji, 100).trim(),
              categoryId: textValue(option.categoryId, 20).trim(),
              style: ["primary", "secondary", "success", "danger"].includes(option.style) ? option.style : "primary",
            }))
            : [];
          const optionKeys = new Set(options.map((option) => option.key));
          if (!options.length || options.some((option) =>
            !/^[a-z0-9_-]{1,80}$/.test(option.key)
            || !option.label
            || (option.categoryId && !isSnowflake(option.categoryId))
          ) || optionKeys.size !== options.length) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: "Ticket options need unique keys, labels, and valid category IDs." }));
            return;
          }
          const previous = ticketConfig.get(guildId) || {};
          const savedTicket = {
            ...previous,
            panelMode: ticketInput.panelMode === "select" ? "select" : "buttons",
            panelOptions: options,
            panelEmbed: normalizeSupportEmbed(ticketInput.panelEmbed),
            openedEmbed: normalizeSupportEmbed(ticketInput.openedEmbed),
            openedLogEmbed: normalizeSupportEmbed(ticketInput.openedLogEmbed || previous.openedLogEmbed),
            closedEmbed: normalizeSupportEmbed(ticketInput.closedEmbed),
          };
          await upsertGuildSettings(guildId, {
            ticket_support_category: savedTicket.supportCategoryId || null,
            ticket_appeal_category: savedTicket.appealCategoryId || null,
            ticket_partnership_category: savedTicket.partnershipCategoryId || null,
            staff_role_id: savedTicket.staffRoleId || null,
            ticket_log_channel: savedTicket.logChannelId || null,
            ticket_ui_config: JSON.stringify({
              panelMode: savedTicket.panelMode,
              panelOptions: savedTicket.panelOptions,
              panelEmbed: savedTicket.panelEmbed,
              openedEmbed: savedTicket.openedEmbed,
              openedLogEmbed: savedTicket.openedLogEmbed,
              closedEmbed: savedTicket.closedEmbed,
            }),
          });
          ticketConfig.set(guildId, savedTicket);
        }

        if (boostInput) {
          const previous = boosterConfigs.get(guildId) || {};
          const enabled = Boolean(boostInput.enabled);
          const channelId = textValue(boostInput.channelId ?? previous.channelId, 20).trim();
          const content = textValue(boostInput.content ?? previous.content, 2000);
          const embed = normalizeSupportEmbed(boostInput.embed || previous.embed);
          if (enabled) {
            if (!isSnowflake(channelId)) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: "Enabled boost thank-yous need a valid channel ID." }));
              return;
            }
            const channel = await guild.channels.fetch(channelId).catch(() => null);
            if (!channel?.isTextBased?.()) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: "The configured boost thank-you channel could not be found." }));
              return;
            }
            if (!content.trim() && !hasSupportEmbedContent(embed)) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: "Add message text or at least one embed field before enabling boost thank-yous." }));
              return;
            }
          }
          const savedBoost = { enabled, channelId, content, embed };
          await upsertGuildSettings(guildId, {
            booster_message_config: JSON.stringify(savedBoost),
          });
          boosterConfigs.set(guildId, savedBoost);
        }

        if (twitchSubscriberInput) {
          const previous = twitchSubscriberConfigs.get(guildId) || {};
          const enabled = Boolean(twitchSubscriberInput.enabled);
          const channelId = textValue(twitchSubscriberInput.channelId ?? previous.channelId, 20).trim();
          const roleId = textValue(twitchSubscriberInput.roleId ?? previous.roleId, 20).trim();
          const content = textValue(twitchSubscriberInput.content ?? previous.content, 2000);
          const embed = normalizeSupportEmbed(twitchSubscriberInput.embed || previous.embed);
          if (enabled) {
            if (!isSnowflake(channelId) || !isSnowflake(roleId)) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: "Enabled Twitch thank-yous need valid channel and subscriber role IDs." }));
              return;
            }
            const channel = await guild.channels.fetch(channelId).catch(() => null);
            if (!channel?.isTextBased?.() || !guild.roles.cache.has(roleId)) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: "The configured Twitch thank-you channel or subscriber role could not be found." }));
              return;
            }
            if (!content.trim() && !hasSupportEmbedContent(embed)) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: "Add message text or at least one embed field before enabling Twitch thank-yous." }));
              return;
            }
          }
          const savedTwitchSubscriber = { enabled, channelId, roleId, content, embed };
          await upsertGuildSettings(guildId, {
            twitch_subscriber_config: JSON.stringify(savedTwitchSubscriber),
          });
          twitchSubscriberConfigs.set(guildId, savedTwitchSubscriber);
        }

        if (modmailInput) {
          const previous = modmailConfigs.get(guildId) || {};
          const enabled = Boolean(modmailInput.enabled);
          const categoryId = textValue(modmailInput.categoryId ?? previous.categoryId, 20).trim();
          const logChannelId = textValue(modmailInput.logChannelId ?? previous.logChannelId, 20).trim();
          const staffRoleId = textValue(modmailInput.staffRoleId ?? previous.staffRoleId, 20).trim();
          if (enabled && (!isSnowflake(categoryId) || !isSnowflake(logChannelId) || !isSnowflake(staffRoleId))) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: "Enabled ModMail needs a valid category, log channel, and staff role ID." }));
            return;
          }
          const categories = Array.isArray(modmailInput.categories)
            ? modmailInput.categories.slice(0, 25).map((category) => ({
              key: textValue(category.key, 50).trim().toLowerCase(),
              label: textValue(category.label, 100).trim(),
              description: textValue(category.description || category.label, 100).trim(),
              emoji: textValue(category.emoji, 100).trim(),
            }))
            : previous.categories || [];
          const categoryKeys = new Set(categories.map((category) => category.key));
          if (!categories.length || categories.some((category) =>
            !/^[a-z0-9_-]{1,50}$/.test(category.key)
            || !category.label
          ) || categoryKeys.size !== categories.length) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: "ModMail needs categories with unique keys and labels." }));
            return;
          }
          const embedKeys = ["serverPicker", "topicPicker", "opened", "userMessage", "staffReply", "closed"];
          const embeds = Object.fromEntries(embedKeys.map((key) => [
            key,
            normalizeSupportEmbed(modmailInput.embeds?.[key] || previous.embeds?.[key]),
          ]));
          const responseTimeoutMinutes = Math.max(1, Math.min(1440, Math.round(Number(modmailInput.responseTimeoutMinutes) || 15)));
          if (enabled) {
            const categoryChannel = await guild.channels.fetch(categoryId).catch(() => null);
            const logChannel = await guild.channels.fetch(logChannelId).catch(() => null);
            if (categoryChannel?.type !== ChannelType.GuildCategory
              || !logChannel?.isTextBased?.()
              || !guild.roles.cache.has(staffRoleId)) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: "The configured ModMail category, log channel, or staff role could not be found." }));
              return;
            }
          }
          const savedModmail = {
            guildId,
            categoryId,
            logChannelId,
            staffRoleId,
            enabled,
            categories,
            embeds,
            responseTimeoutMinutes,
          };
          await upsertModmailConfig(savedModmail);
          modmailConfigs.set(guildId, savedModmail);
        }

        res.end(JSON.stringify({ success: true }));
      } catch (error) {
        console.error("Support configuration save failed:", error);
        res.statusCode = 500;
        res.end(JSON.stringify({ error: "The support settings could not be saved." }));
      }
      return;
    }

    if (url === "/api/support/panel") {
      const { guildId, channelId } = body;
      if (!guildId || !isSnowflake(channelId)) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "guildId and a valid channelId are required" }));
        return;
      }
      const guild = client.guilds.cache.get(guildId);
      if (!guild) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "Server not found" }));
        return;
      }
      try {
        const channel = await guild.channels.fetch(channelId).catch(() => null);
        if (!channel?.isTextBased?.() || channel.guildId !== guildId) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "Choose a text channel from the selected server." }));
          return;
        }
        const message = await publishTicketPanel(channel);
        res.end(JSON.stringify({ success: true, messageId: message.id }));
      } catch (error) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: error.message || "The ticket panel could not be published." }));
      }
      return;
    }

    if (url === "/api/send-embed") {
      const {
        guildId,
        channelId,
        title,
        description,
        color,
        footer,
        image,
        thumbnail,
      } = body;
      if (!channelId || !title || !description) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "channelId, title, and description are required" }));
        return;
      }

      try {
        let channel;
        if (guildId) {
          const guild = await client.guilds.fetch(guildId);
          channel = await guild.channels.fetch(channelId);
        } else {
          channel = await client.channels.fetch(channelId);
        }

        const hexColor = color ? parseInt(color.replace("#", ""), 16) : NILOU_RED;
        const embed = new EmbedBuilder()
          .setColor(isNaN(hexColor) ? NILOU_RED : hexColor)
          .setTitle(`✦ ${title}`)
          .setDescription(description.replace(/\\n/g, "\n"))
          .setFooter(footer ? { text: `🌸 ${footer}` } : FOOTER_MAIN)
          .setTimestamp();

        if (image) embed.setImage(image);
        if (thumbnail) embed.setThumbnail(thumbnail);

        await channel.send({ embeds: [embed] });
        res.end(JSON.stringify({ success: true }));
      } catch (err) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (url === "/api/post-countdown") {
      const { guildId, channelId } = body;
      if (!guildId || !channelId) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "guildId and channelId required" }));
        return;
      }

      const cd = countdowns.get(guildId);
      if (!cd) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "No countdown set for this guild" }));
        return;
      }

      try {
        const guild = await client.guilds.fetch(guildId);
        const channel = await guild.channels.fetch(channelId);
        const msg = await channel.send({ embeds: [buildCountdownEmbed(cd)] });
        pinnedCountdowns.set(guildId, { channelId, messageId: msg.id });

        const { startPinInterval } = await import("./commands/countdown.js");
        await startPinInterval(client, guildId);

        res.end(JSON.stringify({ success: true, messageId: msg.id }));
      } catch (err) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (url === "/api/trigger/add") {
      const { guildId, phrase, response, exact } = body;
      if (!guildId || !phrase || !response) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "guildId, phrase, and response required" }));
        return;
      }
      if (!triggers.has(guildId)) triggers.set(guildId, []);
      const list = triggers.get(guildId);
      const idx = list.findIndex((t) => t.phrase === phrase.toLowerCase());
      if (idx !== -1) list.splice(idx, 1);
      const p = phrase.toLowerCase();
      const r = response.replace(/\\n/g, "\n");
      list.push({ phrase: p, response: r, exact: !!exact });
      triggers.set(guildId, list);
      await upsertTrigger(guildId, p, r, !!exact);
      res.end(JSON.stringify({ success: true }));
      return;
    }

    if (url === "/api/trigger/remove") {
      const { guildId, phrase } = body;
      if (!guildId || !phrase) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "guildId and phrase required" }));
        return;
      }
      const list = triggers.get(guildId) || [];
      triggers.set(guildId, list.filter((t) => t.phrase !== phrase.toLowerCase()));
      await deleteTrigger(guildId, phrase.toLowerCase());
      res.end(JSON.stringify({ success: true }));
      return;
    }

    if (url === "/api/logging/update") {
      const { guildId, enabled, channelId, events } = body;
      if (!guildId) { res.statusCode = 400; res.end(JSON.stringify({ error: "guildId required" })); return; }
      const current = loggingConfig.get(guildId) || { enabled: false, channelId: null, events: [] };
      if (enabled !== undefined) current.enabled = !!enabled;
      if (channelId !== undefined) current.channelId = channelId;
      if (events !== undefined) current.events = events;
      loggingConfig.set(guildId, current);
      await upsertGuildSettings(guildId, {
        logging_enabled: current.enabled,
        log_channel_id: current.channelId,
        log_events: JSON.stringify(current.events),
      });
      res.end(JSON.stringify({ success: true }));
      return;
    }

    if (url === "/api/welcome/update") {
      const { guildId, channelId, title, message, color, thumbnail, image, showFields } = body;
      if (!guildId || !channelId) { res.statusCode = 400; res.end(JSON.stringify({ error: "guildId and channelId required" })); return; }
      const parsedColor = color ? parseInt(String(color).replace("#",""), 16) : 0xE84057;
      const config = {
        channelId,
        title:      title      || null,
        message:    message    || null,
        color:      isNaN(parsedColor) ? 0xE84057 : parsedColor,
        thumbnail:  thumbnail  || "avatar",
        image:      image      || null,
        showFields: showFields !== false,
      };
      welcomeChannels.set(guildId, config);
      await upsertGuildSettings(guildId, {
        welcome_channel_id:  channelId,
        welcome_title:       config.title,
        welcome_description: config.message,
        welcome_color:       config.color,
        welcome_thumbnail:   config.thumbnail,
        welcome_image_url:   config.image,
        welcome_show_fields: config.showFields,
      });
      res.end(JSON.stringify({ success: true }));
      return;
    }

    if (url === "/api/welcome/get") {
      const { guildId } = body;
      if (!guildId) { res.statusCode = 400; res.end(JSON.stringify({ error: "guildId required" })); return; }
      const config = welcomeChannels.get(guildId) || null;
      res.end(JSON.stringify(config));
      return;
    }

    if (url === "/api/drops") {
      const list = [];
      for (const [channelId, drop] of pendingDrops) {
        list.push({ channelId, ...drop, remainingMs: Math.max(0, drop.expiry - Date.now()) });
      }
      res.end(JSON.stringify(list));
      return;
    }
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ error: "Not found" }));
}

handleDashboardRequest = createDashboard({
  client,
  legacyApi: processApiRequest,
  deps: { getAllWarnings, removeWarning, getTicketDashboardConfig, getModmailDashboardConfig },
});

// The raw API port is only for local tooling now, and goes through the same login/permission checks.
const server = createServer(async (req, res) => {
  const handled = await handleDashboardRequest(req, res).catch(() => false);
  if (!handled) {
    res.statusCode = 404;
    res.end();
  }
});

server.listen(BOT_API_PORT, "127.0.0.1", () => {
  console.log(`🌐 Bot HTTP API running on port ${BOT_API_PORT} (localhost only)`);
});
