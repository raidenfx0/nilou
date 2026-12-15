// Tests for the container look: the kit, the header picture, /help and the info
// commands. Nothing here talks to Discord; the limits checked are the ones Discord
// documents (40 components and 4,000 characters of text per message).
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageFlags } from "discord.js";

import {
  V2, PRIVATE, MAX_COMPONENTS, MAX_TEXT, NO_PINGS,
  view, edit, legacyClear, card, clip, countComponents, textLength,
  text, section, button, rule,
} from "../src/ui/kit.js";
import { renderBanner, BANNER_WIDTH, BANNER_HEIGHT } from "../src/ui/banner.js";
import { ensureFonts } from "../src/ui/fonts.js";
import { commandIds, mention, resetCommandIds } from "../src/ui/commands.js";
import * as help from "../src/commands/help.js";
import { pingCard, execute as pingExecute } from "../src/commands/ping.js";
import { uptimeText, botinfoMessage } from "../src/commands/botinfo.js";
import { serverinfoMessage, execute as serverinfoExecute } from "../src/commands/serverinfo.js";
import { aboutMessage } from "../src/commands/about.js";
import { nilouMessage } from "../src/commands/nilou.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const commandsDir = path.join(here, "..", "src", "commands");

// Some command files start timers or open a database pool when imported.
after(() => setImmediate(() => process.exit(0)));

async function realCommands() {
  const commands = new Map();
  for (const file of fs.readdirSync(commandsDir).filter((f) => f.endsWith(".js")).sort()) {
    const mod = await import(pathToFileURL(path.join(commandsDir, file)).href);
    if (mod.data?.toJSON) commands.set(mod.data.name, mod);
  }
  return commands;
}

/** Every component in a message, as plain JSON. */
const json = (message) => message.components.map((c) => c.toJSON());
const flat = (node) => [node, ...(node.components ?? []).flatMap(flat), ...(node.accessory ? flat(node.accessory) : [])];
const allNodes = (message) => json(message).flatMap(flat);
const allText = (message) => allNodes(message).filter((n) => n.type === 10).map((n) => n.content).join("\n");

/** What a V2 message must look like to Discord. */
function assertContainerMessage(message) {
  assert.ok(message.flags & V2, "has the V2 flag");
  assert.equal(message.content, undefined, "no content with the V2 flag");
  assert.equal(message.embeds, undefined, "no embeds with the V2 flag");
  assert.deepEqual(message.allowedMentions, NO_PINGS, "mentions are off");
  assert.equal(message.components.length, 1);
  const [box] = json(message);
  assert.equal(box.type, 17, "one container");
  assert.equal(box.accent_color, undefined, "colourless");
  assert.ok(countComponents(message) <= MAX_COMPONENTS, `components ${countComponents(message)} <= ${MAX_COMPONENTS}`);
  assert.ok(textLength(message) <= MAX_TEXT, `text ${textLength(message)} <= ${MAX_TEXT}`);
}

// ── kit ──────────────────────────────────────────────────────────────────────

test("kit.view builds one colourless container and skips empty parts", () => {
  const message = view([text("hello"), null, false, [rule(), text("again")]]);
  assertContainerMessage(message);
  assert.deepEqual(json(message)[0].components.map((c) => c.type), [10, 14, 10]);
});

test("kit.view refuses a part it cannot place", () => {
  assert.throws(() => view([{ nope: true }]), /cannot place/);
});

test("kit.section is plain text without an accessory, a real section with one", () => {
  assert.equal(section("a").length, 1);
  const withButton = section("a", { button: button({ id: "x", label: "Go" }) });
  assert.equal(withButton.toJSON().accessory.type, 2);
  const withArt = section("a", { art: "https://example.com/a.png" });
  assert.equal(withArt.toJSON().accessory.type, 11);
});

test("kit.edit keeps the flag, drops old attachments, and keeps new files", () => {
  const message = view([text("x")], { files: ["f"] });
  const updated = edit(message);
  assert.equal(updated.flags, V2);
  assert.deepEqual(updated.attachments, []);
  assert.deepEqual(updated.files, ["f"]);
  assert.equal(edit(view([text("x")])).files, undefined);
});

test("kit.legacyClear only clears old content from messages that are not containers yet", () => {
  const old = { message: { flags: { has: () => false } } };
  const already = { message: { flags: { has: (f) => f === V2 } } };
  assert.deepEqual(legacyClear(old), { content: null, embeds: [] });
  assert.deepEqual(legacyClear(already), {});
  assert.deepEqual(legacyClear({}), { content: null, embeds: [] });
});

test("kit.clip and the counters", () => {
  assert.equal(clip("abc", 5), "abc");
  assert.equal(clip("abcdefgh", 5), "abcd…");
  assert.equal(clip(null, 5), "");
  const message = card({ title: "T", sub: "s", lines: ["a", "b"] });
  assert.equal(textLength(message), "**T**\n-# s".length + 2);
  assert.equal(countComponents(message), 1 + 1 + 2); // box + heading + two lines
  assert.equal(PRIVATE, V2 | MessageFlags.Ephemeral);
});

// ── header picture and fonts ─────────────────────────────────────────────────

test("the bundled font loads", () => {
  const loaded = ensureFonts();
  assert.ok(loaded.length >= 4, `loaded ${loaded.join(", ")}`);
  assert.ok(loaded.every((f) => /^inter-/.test(f)));
});

test("the banner is a PNG of the documented size and is cached", () => {
  const png = renderBanner({ kicker: "Nilou", title: "Command Center", sub: "1 command · 1 category" });
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(16), BANNER_WIDTH);
  assert.equal(png.readUInt32BE(20), BANNER_HEIGHT);
  assert.ok(png.length < 200_000, `small enough to send often (${png.length} bytes)`);
  assert.equal(renderBanner({ kicker: "Nilou", title: "Command Center", sub: "1 command · 1 category" }), png);
  // A very long title still draws.
  assert.ok(renderBanner({ title: "x".repeat(200) }).length > 1000);
});

// ── clickable command names ──────────────────────────────────────────────────

test("mention builds a tappable command, or plain text without an id", () => {
  const ids = new Map([["music", "123"]]);
  assert.equal(mention("music play", ids), "</music play:123>");
  assert.equal(mention("ping", ids), "`/ping`");
  assert.equal(mention("ping", undefined), "`/ping`");
});

test("commandIds never keeps anyone waiting, and remembers a good answer", async () => {
  resetCommandIds();
  const hang = { application: { commands: { fetch: () => new Promise(() => {}) } } };
  const started = Date.now();
  const none = await commandIds(hang);
  assert.equal(none.size, 0);
  assert.ok(Date.now() - started < 2500, "gives up quickly");

  // After a failure it does not ask again straight away.
  let calls = 0;
  const good = { application: { commands: { fetch: async () => { calls += 1; return new Map([["a", { name: "a", id: "1" }]]); } } } };
  assert.equal((await commandIds(good)).size, 0);
  assert.equal(calls, 0);

  resetCommandIds();
  assert.equal((await commandIds(good)).get("a"), "1");
  await commandIds(good);
  assert.equal(calls, 1, "the answer is remembered");
  resetCommandIds();
});

// ── /help ────────────────────────────────────────────────────────────────────

test("help has a home for every real command, and nothing stale", async () => {
  const commands = await realCommands();
  assert.ok(commands.size >= 40, `found ${commands.size} commands`);
  const model = help.buildHelp(commands);
  const more = model.categories.find((c) => c.id === "more");
  assert.equal(
    more, undefined,
    `These commands have no category in src/commands/help.js: ${more?.groups.flatMap((g) => g.entries.map((e) => e.path)).join(", ")}`,
  );

  const real = new Set(help.listEntries(commands).flatMap((e) => [e.path, e.top]));
  for (const cat of help.CATEGORIES) {
    for (const group of cat.groups) {
      for (const p of group.paths) assert.ok(real.has(p), `help lists "${p}" in ${cat.id}, but no such command exists`);
    }
  }
  const listed = model.categories.reduce((n, c) => n + c.count, 0);
  assert.equal(listed, model.total, "every command is listed exactly once");
});

test("every help screen is a valid container within Discord's limits", async () => {
  const commands = await realCommands();
  const model = help.buildHelp(commands);
  const ids = new Map([...commands.keys()].map((name, i) => [name, String(100000000000000000n + BigInt(i))]));

  const overview = help.overviewMessage(model);
  assertContainerMessage(overview);
  assert.equal(overview.files.length, 1);
  assert.equal(overview.files[0].name, "nilou-help.png");
  assert.match(allText(overview), /Command Center|Everything Nilou can do/);

  for (const cat of model.categories) {
    const pages = help.paginate(cat.groups);
    for (let p = 0; p < pages.length; p += 1) {
      const message = help.categoryMessage(model, cat.id, p, ids);
      assertContainerMessage(message);
      const buttons = allNodes(message).filter((n) => n.type === 2 && n.custom_id);
      const idsUsed = buttons.map((b) => b.custom_id);
      assert.equal(new Set(idsUsed).size, idsUsed.length, `${cat.id} p${p}: button ids are unique`);
      assert.ok(idsUsed.every((id) => id.length <= 100));
      const menu = allNodes(message).find((n) => n.type === 3);
      assert.equal(menu.custom_id, "help_category");
      assert.ok(menu.options.length <= 25);
      assert.equal(menu.options.filter((o) => o.default).length, 1, "the current category is selected");
      assert.equal(message.files, undefined, "category pages carry no picture");
    }
  }
});

test("long categories are split into whole groups, short ones stay on one page", async () => {
  const model = help.buildHelp(await realCommands());
  const music = model.categories.find((c) => c.id === "music");
  const pages = help.paginate(music.groups);
  assert.equal(pages.length, 3);
  for (const page of pages) {
    assert.ok(page.reduce((n, g) => n + g.entries.length, 0) <= 12);
  }
  for (const id of ["general", "genshin", "games", "automation"]) {
    assert.equal(help.paginate(model.categories.find((c) => c.id === id).groups).length, 1, id);
  }
  // A group longer than a page is cut into even parts, never a stub.
  const big = [{ title: "Big", entries: Array.from({ length: 25 }, (_, i) => ({ path: `c${i}`, top: "c", desc: "d" })) }];
  assert.deepEqual(help.paginate(big, 12, 16).map((p) => p[0].entries.length), [9, 9, 7]);
});

test("help lines use tappable names when ids are known", async () => {
  const commands = await realCommands();
  const model = help.buildHelp(commands);
  const withIds = help.categoryMessage(model, "music", 0, new Map([["music", "42"]]));
  assert.match(allText(withIds), /<\/music play:42>/);
  const without = help.categoryMessage(model, "music", 0, new Map());
  assert.match(allText(without), /`\/music play`/);
});

function fakeInteraction(extra = {}) {
  const calls = [];
  const record = (name) => async (arg) => { calls.push([name, arg]); };
  return {
    calls,
    client: {
      commands: extra.commands,
      application: { commands: { fetch: async () => new Map([["music", { name: "music", id: "42" }]]) } },
    },
    message: extra.message ?? { flags: { has: (f) => f === V2 } },
    customId: extra.customId,
    values: extra.values,
    reply: record("reply"),
    update: record("update"),
    deferUpdate: record("deferUpdate"),
  };
}

test("/help replies privately with the overview and its picture", async () => {
  resetCommandIds();
  const i = fakeInteraction({ commands: await realCommands() });
  await help.execute(i);
  const [name, arg] = i.calls[0];
  assert.equal(name, "reply");
  assert.equal(arg.flags, PRIVATE);
  assert.equal(arg.files.length, 1);
  assert.equal(arg.content, undefined);
});

test("help buttons move between the overview, categories and pages", async () => {
  resetCommandIds();
  const commands = await realCommands();

  let i = fakeInteraction({ commands, customId: "help_open:music" });
  await help.handleHelpButton(i);
  let [, arg] = i.calls[0];
  assert.equal(arg.flags, V2);
  assert.deepEqual(arg.attachments, []);
  assert.equal(arg.files, undefined);
  assert.match(allText(arg), /Music/);
  assert.match(allText(arg), /page 1 of 3/);
  assert.equal(arg.content, undefined, "a container is never given content");

  i = fakeInteraction({ commands, customId: "help_next:music:0" });
  await help.handleHelpButton(i);
  assert.match(allText(i.calls[0][1]), /page 2 of 3/);

  i = fakeInteraction({ commands, customId: "help_prev:music:2" });
  await help.handleHelpButton(i);
  assert.match(allText(i.calls[0][1]), /page 2 of 3/);

  i = fakeInteraction({ commands, customId: "help_next:music:2" });
  await help.handleHelpButton(i);
  assert.match(allText(i.calls[0][1]), /page 3 of 3/, "cannot go past the last page");

  i = fakeInteraction({ commands, customId: "help_home" });
  await help.handleHelpButton(i);
  [, arg] = i.calls[0];
  assert.equal(arg.files.length, 1, "going home sends the picture again");
  assert.match(allText(arg), /Everything Nilou can do/);

  i = fakeInteraction({ commands, customId: "help_open:no-such-category" });
  await help.handleHelpButton(i);
  assert.match(allText(i.calls[0][1]), /Everything Nilou can do/, "a stale category falls back to the overview");

  for (const id of ["help_page_indicator", "help_unknown"]) {
    i = fakeInteraction({ commands, customId: id });
    await help.handleHelpButton(i);
    assert.equal(i.calls[0][0], "deferUpdate", id);
  }
});

test("help messages sent before this design are converted cleanly", async () => {
  resetCommandIds();
  const commands = await realCommands();
  const legacy = { flags: { has: () => false } };

  let i = fakeInteraction({ commands, values: ["economy"], message: legacy });
  await help.handleHelpSelect(i);
  let [, arg] = i.calls[0];
  assert.equal(arg.content, null);
  assert.deepEqual(arg.embeds, []);
  assert.match(allText(arg), /Economy/);

  i = fakeInteraction({ commands, customId: "help_close", message: legacy });
  await help.handleHelpButton(i);
  [, arg] = i.calls[0];
  assert.equal(arg.content, null);
  assert.match(allText(arg), /Help closed/);

  // A message that is already a container must not be given content or embeds.
  i = fakeInteraction({ commands, values: ["economy"] });
  await help.handleHelpSelect(i);
  assert.equal("content" in i.calls[0][1], false);
  assert.equal("embeds" in i.calls[0][1], false);
});

// ── the info commands ────────────────────────────────────────────────────────

test("/ping shows both latencies and survives an unknown gateway value", () => {
  const ok = pingCard(54, 121);
  assertContainerMessage(ok);
  assert.match(allText(ok), /Gateway \*\*54 ms\*\*\s+·\s+API \*\*121 ms\*\*/);
  assert.match(allText(ok), /🟡 Good/);
  assert.match(allText(pingCard(-1, 30)), /Gateway \*\*–\*\*/);
  assert.match(allText(pingCard(-1, -1)), /Unknown/);
  assert.match(allText(pingCard(20, 900)), /🔴 Poor/);
});

test("/ping sends a card first, then edits it with the measured latency", async () => {
  const calls = [];
  const i = {
    createdTimestamp: 1000,
    client: { ws: { ping: 42 } },
    reply: async (arg) => { calls.push(["reply", arg]); return { resource: { message: { createdTimestamp: 1100 } } }; },
    editReply: async (arg) => { calls.push(["editReply", arg]); },
  };
  await pingExecute(i);
  assert.equal(calls[0][1].withResponse, true);
  assert.ok(calls[0][1].flags & V2);
  assert.match(allText(calls[1][1]), /API \*\*100 ms\*\*/);
  assert.ok(calls[1][1].flags & V2, "the edit keeps the container flag");
});

test("uptimeText is short and readable", () => {
  assert.equal(uptimeText(59), "59s");
  assert.equal(uptimeText(3700), "1h 1m");
  assert.equal(uptimeText(93784), "1d 2h");
  assert.equal(uptimeText(125), "2m 5s");
  assert.equal(uptimeText(-5), "0s");
});

test("/botinfo has the picture, a thumbnail, link buttons and one stats line", () => {
  const message = botinfoMessage({ avatar: "https://example.com/a.png", servers: 12, members: 3402, ping: 54, uptime: 93784 });
  assertContainerMessage(message);
  assert.equal(message.files[0].name, "nilou-about.png");
  const nodes = allNodes(message);
  assert.ok(nodes.some((n) => n.type === 12), "picture");
  assert.ok(nodes.some((n) => n.type === 11 && n.media.url === "https://example.com/a.png"), "avatar thumbnail");
  assert.equal(nodes.filter((n) => n.type === 2 && n.url).length, 2, "two link buttons");
  assert.match(allText(message), /12 servers · 3,402 members · 54 ms · up 1d 2h/);
  assert.match(allText(botinfoMessage({ avatar: "https://example.com/a.png", servers: 1, members: 1, ping: -1, uptime: 5 })), /1 servers · 1 members · up 5s/);
});

const serverInfo = (extra = {}) => ({
  name: "Zubayr", description: null, icon: "https://example.com/i.png", banner: null,
  ownerId: "111", createdAt: 1_600_000_000_000, members: 12345, roles: 58, text: 40, voice: 12,
  categories: 6, verification: "Medium", boostTier: 2, boosts: 14, id: "999", ...extra,
});

test("/serverinfo is a container with the facts on few lines", () => {
  const message = serverinfoMessage(serverInfo());
  assertContainerMessage(message);
  const t = allText(message);
  assert.match(t, /\*\*Zubayr\*\*/);
  assert.match(t, /No description set/);
  assert.match(t, /<@111> · created <t:1600000000:R>/);
  assert.match(t, /\*\*12,345\*\* members/);
  assert.match(t, /Boost \*\*tier 2\*\* \(14 boosts\)/);
  assert.equal(allNodes(message).filter((n) => n.type === 12).length, 0, "no picture without a banner");
  assert.equal(allNodes(serverinfoMessage(serverInfo({ banner: "https://example.com/b.png" }))).filter((n) => n.type === 12).length, 1);
  assert.equal(allNodes(serverinfoMessage(serverInfo({ icon: null }))).filter((n) => n.type === 11).length, 0);
});

test("/serverinfo outside a server says so privately", async () => {
  const calls = [];
  await serverinfoExecute({ guild: null, reply: async (arg) => { calls.push(arg); } });
  assert.equal(calls[0].ephemeral, true);
  assert.match(calls[0].content, /only works inside a server/);
});

test("/about shows tappable commands when ids are known", () => {
  const plain = aboutMessage(new Map());
  assertContainerMessage(plain);
  assert.match(allText(plain), /`\/register`/);
  const tappable = aboutMessage(new Map([["register", "7"], ["build", "8"]]));
  assert.match(allText(tappable), /<\/register:7>/);
  assert.match(allText(tappable), /Enka\.Network/);
  assert.match(allText(tappable), /HoYoverse/);
});

test("/nilou is a heading, one picture and a caption", () => {
  const message = nilouMessage("https://example.com/n.jpg", "A dance for the waters");
  assertContainerMessage(message);
  assert.deepEqual(json(message)[0].components.map((c) => c.type), [10, 12, 10]);
  assert.equal(json(message)[0].components[1].items[0].media.url, "https://example.com/n.jpg");
});
