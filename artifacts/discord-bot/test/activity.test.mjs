import test, { after } from "node:test";
import assert from "node:assert/strict";

// A database that is not there: nothing in this file connects to a real one.
process.env.DATABASE_URL ||= "postgres://nobody:nothing@127.0.0.1:1/none";

const { pool } = await import("../src/db/index.js");
const { activityCounters } = await import("../src/data/store.js");
const { flushActivity } = await import("../src/events/messageCreate.js");

after(() => setImmediate(() => process.exit(0)));

const entry = (over = {}) => ({
  guildId: "g1", userId: "u1", timestamp: 1_700_000_000_000, count: 7,
  dayKey: "2026-12-15", monthKey: "2026-12", ...over,
});

test("message counts that fail to save are kept and sent again, not dropped", async () => {
  const calls = [];
  let failing = true;
  pool.query = async (_sql, params) => {
    calls.push(params);
    if (failing) throw new Error("connection terminated");
  };
  const warn = console.warn;
  const warned = [];
  console.warn = (...args) => warned.push(args.join(" "));

  try {
    activityCounters.set("g1:u1", entry());
    await flushActivity();
    assert.equal(activityCounters.size, 0, "live counters are cleared");
    assert.equal(calls.length, 1);
    assert.match(warned.join("\n"), /will retry/);

    // The database comes back: the same count is sent again, nothing was lost.
    failing = false;
    await flushActivity();
    assert.equal(calls.length, 2);
    assert.equal(calls[1][3], 7, "the saved count is the original one");
    assert.equal(calls[1][0], "g1");
    assert.equal(calls[1][1], "u1");

    // And it is sent only once.
    await flushActivity();
    assert.equal(calls.length, 2);
  } finally {
    console.warn = warn;
  }
});

test("an empty flush makes no database call", async () => {
  let called = 0;
  pool.query = async () => { called += 1; };
  await flushActivity();
  assert.equal(called, 0);
});
