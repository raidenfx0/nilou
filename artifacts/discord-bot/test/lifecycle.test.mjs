import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  FAILURE_TEXT,
  describeInteraction,
  replyFailure,
  guardInteraction,
  guardEvent,
  createShutdown,
  installProcessGuards,
  installSignalHandlers,
} from "../src/utils/lifecycle.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(here, "../src");
const lifecycleUrl = pathToFileURL(path.join(srcDir, "utils/lifecycle.js")).href;

const quietLog = () => ({ info: mock.fn(), warn: mock.fn(), error: mock.fn() });
const lines = (fn) => fn.mock.calls.map((c) => c.arguments.join(" ")).join("\n");

function fakeInteraction(kind = "button", over = {}) {
  return {
    customId: "help_open:music",
    commandName: undefined,
    replied: false,
    deferred: false,
    isAutocomplete: () => kind === "autocomplete",
    isButton: () => kind === "button",
    isAnySelectMenu: () => kind === "menu",
    isModalSubmit: () => kind === "modal",
    isChatInputCommand: () => kind === "command",
    isRepliable: () => kind !== "autocomplete",
    reply: mock.fn(async () => {}),
    followUp: mock.fn(async () => {}),
    respond: mock.fn(async () => {}),
    ...over,
  };
}

// ─── guardInteraction ────────────────────────────────────────────────────────

test("an error in a button is logged and answered privately, not thrown", async () => {
  const log = quietLog();
  const interaction = fakeInteraction("button", { customId: "connect_spotify" });
  const guarded = guardInteraction(async () => { throw new Error("boom"); }, { log });

  await assert.doesNotReject(guarded(interaction));

  assert.match(lines(log.error), /button connect_spotify failed/);
  assert.match(lines(log.error), /boom/);
  assert.equal(interaction.reply.mock.callCount(), 1);
  const sent = interaction.reply.mock.calls[0].arguments[0];
  assert.equal(sent.content, FAILURE_TEXT);
  assert.equal(sent.flags, 64, "the answer is ephemeral");
});

test("an already deferred interaction gets a follow-up instead of a second reply", async () => {
  const interaction = fakeInteraction("menu", { deferred: true });
  await guardInteraction(async () => { throw new Error("x"); }, { log: quietLog() })(interaction);
  assert.equal(interaction.reply.mock.callCount(), 0);
  assert.equal(interaction.followUp.mock.callCount(), 1);
});

test("a failing autocomplete answers with no choices", async () => {
  const interaction = fakeInteraction("autocomplete", { commandName: "music" });
  await guardInteraction(async () => { throw new Error("x"); }, { log: quietLog() })(interaction);
  assert.equal(interaction.respond.mock.callCount(), 1);
  assert.deepEqual(interaction.respond.mock.calls[0].arguments[0], []);
  assert.equal(interaction.reply.mock.callCount(), 0);
});

test("an expired interaction cannot make the guard throw", async () => {
  const interaction = fakeInteraction("button", {
    reply: mock.fn(async () => { throw new Error("Unknown interaction"); }),
  });
  await assert.doesNotReject(replyFailure(interaction));
  await assert.doesNotReject(guardInteraction(async () => { throw new Error("x"); }, { log: quietLog() })(interaction));
});

test("a handler that succeeds is left alone", async () => {
  const interaction = fakeInteraction();
  const log = quietLog();
  await guardInteraction(async () => {}, { log })(interaction);
  assert.equal(log.error.mock.callCount(), 0);
  assert.equal(interaction.reply.mock.callCount(), 0);
});

test("the log line names the command or button and never message text", () => {
  assert.equal(describeInteraction(fakeInteraction("command", { commandName: "ban", options: "secret words" })), "command /ban");
  assert.equal(describeInteraction(fakeInteraction("menu", { customId: "ticket:select" })), "menu ticket:select");
  assert.ok(describeInteraction(fakeInteraction("button", { customId: "x".repeat(500) })).length < 100);
});

// ─── guardEvent ──────────────────────────────────────────────────────────────

test("an event listener that rejects is logged and never rejects", async () => {
  const log = quietLog();
  const listener = guardEvent("messageCreate", async () => { throw new Error("db down"); }, { log });
  await assert.doesNotReject(listener({}));
  assert.match(lines(log.error), /Event messageCreate failed/);
});

test("an event listener gets its arguments", async () => {
  const seen = [];
  await guardEvent("x", async (...args) => { seen.push(args); }, { log: quietLog() })(1, 2);
  assert.deepEqual(seen, [[1, 2]]);
});

// ─── createShutdown ──────────────────────────────────────────────────────────

test("shutdown runs the steps in order, keeps going after a failure, then exits once", async () => {
  const order = [];
  const exits = [];
  const log = quietLog();
  const shutdown = createShutdown({
    steps: [
      ["first", () => order.push("first")],
      ["broken", () => { throw new Error("nope"); }],
      ["last", async () => order.push("last")],
    ],
    exit: (code) => exits.push(code),
    log,
  });

  await shutdown("SIGTERM", 0);
  await shutdown("SIGTERM", 0);

  assert.deepEqual(order, ["first", "last"]);
  assert.deepEqual(exits, [0], "exits exactly once");
  assert.match(lines(log.error), /broken: nope/);
  assert.match(lines(log.info), /✓ last/);
});

test("a step that hangs cannot hold the process past the time limit", async () => {
  const exits = [];
  const shutdown = createShutdown({
    steps: [["stuck", () => new Promise(() => {})]],
    timeoutMs: 25,
    exit: (code) => exits.push(code),
    log: quietLog(),
  });
  shutdown("SIGTERM", 0);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(exits, [0]);
});

test("the exit code passed to shutdown is the one used", async () => {
  const exits = [];
  await createShutdown({ steps: [], exit: (c) => exits.push(c), log: quietLog() })("uncaught exception", 1);
  assert.deepEqual(exits, [1]);
});

// ─── process hooks ───────────────────────────────────────────────────────────

test("an unhandled rejection is logged and the bot carries on; an uncaught exception shuts down with code 1", () => {
  const proc = new EventEmitter();
  const log = quietLog();
  const shutdown = mock.fn();
  installProcessGuards({ proc, log, shutdown });

  proc.emit("unhandledRejection", new Error("late failure"));
  assert.equal(shutdown.mock.callCount(), 0);
  assert.match(lines(log.error), /Unhandled rejection/);
  assert.match(lines(log.error), /late failure/);

  proc.emit("uncaughtException", new Error("bad state"));
  assert.deepEqual(shutdown.mock.calls[0].arguments, ["uncaught exception", 1]);
});

test("SIGTERM and SIGINT start a clean shutdown", () => {
  const proc = new EventEmitter();
  const shutdown = mock.fn();
  installSignalHandlers({ proc, shutdown });
  proc.emit("SIGTERM");
  proc.emit("SIGINT");
  assert.deepEqual(shutdown.mock.calls.map((c) => c.arguments), [["SIGTERM", 0], ["SIGINT", 0]]);
});

// ─── the real process ────────────────────────────────────────────────────────

function runChild(body) {
  const script = `
    import { createShutdown, installProcessGuards, installSignalHandlers } from ${JSON.stringify(lifecycleUrl)};
    const shutdown = createShutdown({ steps: [["save", async () => { console.log("saving"); }]] });
    installProcessGuards({ shutdown });
    installSignalHandlers({ shutdown });
    ${body}
  `;
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
}

test("real process: a rejected promise nobody handles does not end the process", () => {
  const r = runChild(`
    Promise.reject(new Error("nobody catches me"));
    setTimeout(() => { console.log("still alive"); process.exit(0); }, 100);
  `);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /still alive/);
  assert.match(r.stderr, /Unhandled rejection/);
});

test("real process: an uncaught exception saves, then exits with code 1", () => {
  const r = runChild(`setTimeout(() => { throw new Error("timer blew up"); }, 10); setTimeout(() => {}, 5000);`);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /saving/);
  assert.match(r.stderr, /timer blew up/);
});

test("real process: SIGTERM saves, then exits with code 0", () => {
  const r = runChild(`setTimeout(() => process.kill(process.pid, "SIGTERM"), 10); setTimeout(() => {}, 5000);`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /saving/);
  assert.match(r.stdout, /Shutdown complete/);
});

// ─── the code itself ─────────────────────────────────────────────────────────

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(full);
    return /\.(js|mjs)$/.test(entry.name) ? [full] : [];
  });
}

test("every relative import in src/ points at a file that exists", () => {
  const importPattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+)["']/g;
  const missing = [];
  for (const file of sourceFiles(srcDir)) {
    const text = fs.readFileSync(file, "utf8");
    for (const [, spec] of text.matchAll(importPattern)) {
      const target = path.resolve(path.dirname(file), spec.split("?")[0]);
      if (!fs.existsSync(target)) missing.push(`${path.relative(srcDir, file)} -> ${spec}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("no password is written in the bot's Lavalink setup", () => {
  const index = fs.readFileSync(path.join(srcDir, "index.js"), "utf8");
  assert.ok(!index.includes("niloubot-lavalink"), "src/index.js must not contain a fixed Lavalink password");
});

test("the interaction listener, the client and the pool are all guarded", () => {
  const index = fs.readFileSync(path.join(srcDir, "index.js"), "utf8");
  assert.match(index, /client\.on\(Events\.InteractionCreate,\s*guardInteraction\(/);
  assert.match(index, /client\.on\(Events\.Error,/);
  assert.match(index, /installProcessGuards\(/);
  assert.match(index, /installSignalHandlers\(/);
  const db = fs.readFileSync(path.join(srcDir, "db/index.js"), "utf8");
  assert.match(db, /pool\.on\("error"/);
  const events = fs.readFileSync(path.join(srcDir, "handlers/events.js"), "utf8");
  assert.match(events, /guardEvent\(/);
});
