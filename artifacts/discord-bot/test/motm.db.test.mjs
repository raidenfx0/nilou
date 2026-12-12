// Integration tests for the Member of the Month SQL against a REAL Postgres.
// Skipped unless MOTM_TEST_DATABASE_URL is set (e.g. postgres://postgres@127.0.0.1:5432/postgres),
// so the normal test run needs no database. It creates/uses its own tables and cleans up after itself.
//   MOTM_TEST_DATABASE_URL=postgres://... node --test artifacts/discord-bot/test/motm.db.test.mjs
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

const URL = process.env.MOTM_TEST_DATABASE_URL;
const opts = { skip: URL ? false : "set MOTM_TEST_DATABASE_URL to run the database tests" };

let testPool, base, motm;
const G = "900000000000000001";
const G2 = "900000000000000002";

before(async () => {
  if (!URL) return;
  process.env.DATABASE_URL = URL;
  testPool = new pg.Pool({ connectionString: URL });
  base = await import("../src/db/index.js");
  // db/index.js pins ssl for hosted Postgres; route its queries through our plain local pool instead.
  base.pool.query = (...args) => testPool.query(...args);
  // ensureTables() ALTERs guild_settings, which the live database already has but the repo never creates.
  await testPool.query("CREATE TABLE IF NOT EXISTS guild_settings (guild_id VARCHAR(50) PRIMARY KEY)");
  motm = await import("../src/db/motm.js");
  await base.ensureTables();
  await testPool.query("DELETE FROM motm_activity WHERE guild_id = ANY($1)", [[G, G2]]);
  await testPool.query("DELETE FROM motm_config WHERE guild_id = ANY($1)", [[G, G2]]);
  await testPool.query("DELETE FROM motm_history WHERE guild_id = ANY($1)", [[G, G2]]);
});
after(async () => {
  if (!URL) return;
  await testPool.query("DELETE FROM motm_activity WHERE guild_id = ANY($1)", [[G, G2]]);
  await testPool.query("DELETE FROM motm_config WHERE guild_id = ANY($1)", [[G, G2]]);
  await testPool.query("DELETE FROM motm_history WHERE guild_id = ANY($1)", [[G, G2]]);
  await testPool.end();
});

test("ensureTables is idempotent and creates the new tables", opts, async () => {
  await base.ensureTables();
  const r = await testPool.query(
    "SELECT table_name FROM information_schema.tables WHERE table_name IN ('motm_config','motm_activity','motm_history') ORDER BY 1");
  assert.deepEqual(r.rows.map((x) => x.table_name), ["motm_activity", "motm_config", "motm_history"]);
});

test("addActivityBatch inserts, then adds to existing rows (upsert), and ignores an empty batch", opts, async () => {
  await motm.addActivityBatch([]);
  await motm.addActivityBatch([
    { guildId: G, day: "2026-11-05", userId: "u1", channelId: "c1", messages: 3, voiceMs: 0 },
    { guildId: G, day: "2026-11-05", userId: "u1", channelId: "v1", messages: 0, voiceMs: 60_000 },
    { guildId: G, day: "2026-11-05", userId: "u2", channelId: "c1", messages: 1, voiceMs: 0 },
  ]);
  await motm.addActivityBatch([
    { guildId: G, day: "2026-11-05", userId: "u1", channelId: "c1", messages: 2, voiceMs: 0 },
    { guildId: G, day: "2026-11-05", userId: "u1", channelId: "v1", messages: 0, voiceMs: 30_000 },
  ]);
  const totals = await motm.getMonthTotalsByUser(G, "2026-11");
  const u1 = totals.find((t) => t.userId === "u1");
  assert.deepEqual(u1, { userId: "u1", messages: 5, voiceMs: 90_000 });
  assert.deepEqual(totals.find((t) => t.userId === "u2"), { userId: "u2", messages: 1, voiceMs: 0 });
  assert.equal(typeof u1.messages, "number", "bigint columns come back as numbers");
});

test("month queries include the 1st and last day and exclude the neighbouring months", opts, async () => {
  await motm.addActivityBatch([
    { guildId: G, day: "2026-10-31", userId: "edge", channelId: "c1", messages: 100, voiceMs: 0 },
    { guildId: G, day: "2026-11-01", userId: "edge", channelId: "c1", messages: 1, voiceMs: 0 },
    { guildId: G, day: "2026-11-30", userId: "edge", channelId: "c1", messages: 2, voiceMs: 0 },
    { guildId: G, day: "2026-12-01", userId: "edge", channelId: "c1", messages: 100, voiceMs: 0 },
  ]);
  const nov = (await motm.getMonthTotalsByUser(G, "2026-11")).find((t) => t.userId === "edge");
  assert.equal(nov.messages, 3);
  const dec = (await motm.getMonthTotalsByUser(G, "2026-12")).find((t) => t.userId === "edge");
  assert.equal(dec.messages, 100);
  assert.ok((await motm.getActivityMonths(G)).includes("2026-10"));
});

test("data is isolated per server", opts, async () => {
  await motm.addActivityBatch([{ guildId: G2, day: "2026-11-05", userId: "u1", channelId: "c1", messages: 999, voiceMs: 0 }]);
  const mine = (await motm.getMonthTotalsByUser(G, "2026-11")).find((t) => t.userId === "u1");
  assert.equal(mine.messages, 5);
});

test("daily, channel and per-user breakdowns", opts, async () => {
  const daily = await motm.getGuildDaily(G, "2026-11");
  const d5 = daily.find((d) => d.day === "2026-11-05");
  assert.deepEqual({ messages: d5.messages, voiceMs: d5.voiceMs, members: d5.members }, { messages: 6, voiceMs: 90_000, members: 2 });
  assert.deepEqual(daily.map((d) => d.day), [...daily.map((d) => d.day)].sort());

  const channels = await motm.getGuildChannels(G, "2026-11");
  assert.equal(channels[0].channelId, "c1");
  assert.equal(channels.find((c) => c.channelId === "v1").voiceMs, 90_000);

  assert.deepEqual((await motm.getUserDaily(G, "u1", "2026-11")).map((d) => [d.day, d.messages, d.voiceMs]), [["2026-11-05", 5, 90_000]]);
  assert.deepEqual((await motm.getUserChannels(G, "u1", "2026-11")).map((c) => c.channelId).sort(), ["c1", "v1"]);
});

test("a large batch is one statement and stays exact", opts, async () => {
  const rows = Array.from({ length: 2000 }, (_, i) => ({ guildId: G, day: "2026-09-10", userId: `bulk${i}`, channelId: "c1", messages: 1, voiceMs: 1000 }));
  await motm.addActivityBatch(rows);
  const totals = await motm.getMonthTotalsByUser(G, "2026-09");
  assert.equal(totals.length, 2000);
  assert.equal(totals.reduce((n, t) => n + t.messages, 0), 2000);
});

test("config: baseline applies only to a brand-new row", opts, async () => {
  const a = await motm.upsertMotmConfig(G, { roleId: "r1", blacklistRoleId: "b1", channelId: "ch1" }, "2026-10");
  assert.equal(a.last_awarded_month, "2026-10");
  const b = await motm.upsertMotmConfig(G, { roleId: "r2", blacklistRoleId: null, channelId: "ch2", enabled: false }, "2099-01");
  assert.equal(b.last_awarded_month, "2026-10", "re-running setup must not reset the award bookkeeping");
  assert.deepEqual([b.role_id, b.blacklist_role_id, b.channel_id, b.enabled], ["r2", null, "ch2", false]);
  assert.equal((await motm.listEnabledMotmConfigs()).some((c) => c.guild_id === G), false, "disabled configs aren't scheduled");
  await motm.upsertMotmConfig(G, { roleId: "r2", channelId: "ch2", enabled: true });
  assert.equal((await motm.listEnabledMotmConfigs()).some((c) => c.guild_id === G), true);
});

test("claimAward: exactly one of many concurrent callers wins, and release allows a retry", opts, async () => {
  await motm.upsertMotmConfig(G, { roleId: "r2", channelId: "ch2" });
  const results = await Promise.all(Array.from({ length: 8 }, () => motm.claimAward(G, "2026-11")));
  assert.equal(results.filter(Boolean).length, 1, "only one claim succeeds");
  assert.equal(results.find(Boolean).previous, "2026-10");
  assert.equal(await motm.claimAward(G, "2026-11"), null, "already claimed");
  await motm.releaseAward(G, "2026-11", "2026-10");
  assert.equal((await motm.getMotmConfig(G)).last_awarded_month, "2026-10");
  assert.ok(await motm.claimAward(G, "2026-11"), "can be claimed again after release");
  // release is a no-op if someone else has since moved on
  await motm.releaseAward(G, "2026-09", "2026-08");
  assert.equal((await motm.getMotmConfig(G)).last_awarded_month, "2026-11");
});

test("claimAward on an unknown server claims nothing", opts, async () => {
  assert.equal(await motm.claimAward("900000000000000099", "2026-11"), null);
});

test("history round-trips and lists newest first", opts, async () => {
  await motm.addMotmHistory(G, { month: "2026-10", userId: "u1", roleId: "r2", points: 486.0612, messages: 361, voiceMs: 3_960_000, kind: "auto" });
  await motm.addMotmHistory(G, { month: "2026-11", userId: "u2", roleId: "r2", points: 100, messages: 16, voiceMs: 0, kind: "manual" });
  const rows = await motm.getMotmHistory(G);
  assert.deepEqual(rows.map((r) => r.month), ["2026-11", "2026-10"]);
  assert.equal(rows[1].points, 486.06);
  assert.equal(rows[1].voiceMs, 3_960_000);
  assert.equal(rows[0].kind, "manual");
  await motm.setCurrentWinner(G, "u2");
  assert.equal((await motm.getMotmConfig(G)).current_winner_id, "u2");
});
