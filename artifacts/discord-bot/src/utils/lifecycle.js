/**
 * Crash and shutdown safety.
 *
 * Without these, one error that nobody catches (a button handler, a timer, a
 * dropped database connection) ends the whole process, and with it every
 * playing queue. Nothing in here changes what a command does.
 *
 *   guardInteraction(fn)      wraps the one interaction listener: log, then answer privately
 *   guardEvent(name, fn)      wraps an event listener: log, never reject
 *   createShutdown({steps})   runs the save/close steps once, in order, within a time limit
 *   installProcessGuards()    unhandledRejection (log, carry on) and
 *                             uncaughtException (log, shut down, exit 1)
 *   installSignalHandlers()   SIGTERM and SIGINT start the shutdown
 */
import { MessageFlags } from "discord.js";

export const SHUTDOWN_TIMEOUT_MS = 10_000;
export const FAILURE_TEXT = "That didn't work. Please try again in a moment.";

const detail = (err) => err?.stack || err?.message || String(err);
const clip = (value, max = 80) => String(value ?? "").slice(0, max);

/** A short, safe label for the log: what kind of interaction and which command or button. Never message text. */
export function describeInteraction(interaction) {
  const id = interaction?.commandName
    ? `/${interaction.commandName}`
    : interaction?.customId
      ? clip(interaction.customId)
      : "unknown";
  const kind = interaction?.isAutocomplete?.() ? "autocomplete"
    : interaction?.isButton?.() ? "button"
    : interaction?.isAnySelectMenu?.() ? "menu"
    : interaction?.isModalSubmit?.() ? "modal"
    : interaction?.isChatInputCommand?.() ? "command"
    : "interaction";
  return `${kind} ${id}`;
}

/** Tell the person something went wrong, without ever throwing (the interaction may have expired). */
export async function replyFailure(interaction) {
  try {
    if (interaction?.isAutocomplete?.()) {
      await interaction.respond([]);
      return;
    }
    if (interaction?.isRepliable && !interaction.isRepliable()) return;
    const message = { content: FAILURE_TEXT, flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) await interaction.followUp(message);
    else await interaction.reply(message);
  } catch {
    // Expired or already answered: nothing more to do.
  }
}

export function guardInteraction(handler, { log = console } = {}) {
  return async (interaction) => {
    try {
      await handler(interaction);
    } catch (err) {
      log.error(`❌ ${describeInteraction(interaction)} failed:`, detail(err));
      await replyFailure(interaction);
    }
  };
}

export function guardEvent(name, handler, { log = console } = {}) {
  return async (...args) => {
    try {
      await handler(...args);
    } catch (err) {
      log.error(`❌ Event ${name} failed:`, detail(err));
    }
  };
}

/**
 * Builds a shutdown function. It runs each step in order (a failing step is
 * logged and the rest still run), then exits. A timer exits anyway after
 * `timeoutMs`, so a stuck step cannot keep the old instance alive past the host's
 * kill time (Render allows 30 s by default). Calling it twice runs it once.
 *
 * @param {{ steps: Array<[string, () => unknown]>, timeoutMs?: number, exit?: (code: number) => void, log?: Pick<Console,"info"|"error"> }} options
 */
export function createShutdown({ steps, timeoutMs = SHUTDOWN_TIMEOUT_MS, exit = (code) => process.exit(code), log = console }) {
  let running = null;
  return function shutdown(reason, code = 0) {
    if (running) return running;
    log.info(`🛑 Shutting down (${reason})...`);
    const timer = setTimeout(() => {
      log.error(`🛑 Shutdown took more than ${Math.round(timeoutMs / 1000)}s, exiting now.`);
      exit(code);
    }, timeoutMs);
    running = (async () => {
      for (const [name, step] of steps) {
        try {
          await step();
          log.info(`   ✓ ${name}`);
        } catch (err) {
          log.error(`   ✗ ${name}: ${err?.message ?? err}`);
        }
      }
      clearTimeout(timer);
      log.info("🛑 Shutdown complete.");
      exit(code);
    })();
    return running;
  };
}

/**
 * An unhandled rejection from one task is logged and the bot carries on.
 * An uncaught exception may leave state broken, so it is logged, the shutdown
 * runs (saving what it can), and the process exits with code 1 for the host to restart.
 */
export function installProcessGuards({ proc = process, log = console, shutdown }) {
  proc.on("unhandledRejection", (reason) => {
    log.error("❌ Unhandled rejection (the bot keeps running):", detail(reason));
  });
  proc.on("uncaughtException", (err) => {
    log.error("❌ Uncaught exception:", detail(err));
    shutdown("uncaught exception", 1);
  });
}

export function installSignalHandlers({ proc = process, shutdown }) {
  proc.on("SIGTERM", () => shutdown("SIGTERM", 0));
  proc.on("SIGINT", () => shutdown("SIGINT", 0));
}
