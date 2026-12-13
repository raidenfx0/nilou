// Run with:  node --test artifacts/discord-bot/test/buildcard.test.mjs
// Needs no network: pictures and the community lookups are replaced by stand-ins.
import test from "node:test";
import assert from "node:assert/strict";
import { createCanvas, loadImage } from "@napi-rs/canvas";

import { card, V2 } from "../src/ui/kit.js";
import { generateBuildCard, weaponSummary, artUrls } from "../src/utils/buildCard.js";
import { parseCharacters } from "../src/utils/enka.js";

const sub = (key, value) => ({ key, value });

function sampleCharacter(extra = {}) {
  return {
    avatarId: 10000002, name: "Kamisato Ayaka", level: 89, maxLevel: 90, constellations: 2,
    talents: [10, 10, 10], artKey: "Ayaka", icon: "UI_AvatarIcon_Ayaka",
    hp: 19544, atk: 2104, def: 822, em: 54, er: "146.6", critRate: "40.8", critDmg: "234.3",
    elementBonus: "61.6", elementName: "Cryo", totalCV: 189.4,
    weapon: {
      name: "Mistsplitter Reforged", icon: "UI_EquipIcon_Sword_Narukami", level: 90, maxLevel: 90,
      rankLevel: 5, refinement: 1,
      stats: [sub("FIGHT_PROP_BASE_ATTACK", 674), sub("FIGHT_PROP_CRITICAL_HURT", 44.1)],
    },
    artifacts: [
      { equipType: "EQUIP_BRACER", icon: "UI_RelicIcon_1", cv: 26.9, mainStat: sub("FIGHT_PROP_HP", 4780),
        subStats: [sub("FIGHT_PROP_CRITICAL", 3.1), sub("FIGHT_PROP_ATTACK_PERCENT", 9.9), sub("FIGHT_PROP_CRITICAL_HURT", 13.2), sub("FIGHT_PROP_CHARGE_EFFICIENCY", 18.1)] },
      { equipType: "EQUIP_DRESS", icon: "UI_RelicIcon_5", cv: 0, mainStat: sub("FIGHT_PROP_CRITICAL_HURT", 62.2),
        subStats: [sub("FIGHT_PROP_ATTACK_PERCENT", 14.6)] },
    ],
    ...extra,
  };
}

async function standIn() {
  const c = createCanvas(256, 256);
  const x = c.getContext("2d");
  x.fillStyle = "#335577";
  x.fillRect(0, 0, 256, 256);
  return loadImage(c.toBuffer("image/png"));
}

function pngSize(buffer) {
  assert.equal(buffer.subarray(1, 4).toString("ascii"), "PNG");
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

test("kit card: heading, picture and dim footer in one colourless container", () => {
  const msg = card({ title: "Ayaka · C2", sub: "Nick · AR 60", image: "attachment://a.png", alt: "card", footer: "Total CV 189" });
  assert.equal(msg.flags & V2, V2);
  assert.equal(msg.content, undefined);
  assert.equal(msg.embeds, undefined);
  assert.deepEqual(msg.allowedMentions, { parse: [] });

  const [box] = msg.components.map((c) => c.toJSON());
  assert.equal(box.type, 17);
  assert.equal(box.accent_color, undefined, "no accent colour");
  assert.deepEqual(box.components.map((c) => c.type), [10, 12, 10]);
  assert.equal(box.components[0].content, "**Ayaka · C2**\n-# Nick · AR 60");
  assert.equal(box.components[1].items[0].media.url, "attachment://a.png");
  assert.equal(box.components[2].content, "-# Total CV 189");
});

test("build card draws a PNG with every picture", async () => {
  const img = await standIn();
  const buffer = await generateBuildCard(sampleCharacter(), { uid: "123456789", nickname: "Traveler" }, false, {
    fetchImage: async () => img,
  });
  assert.deepEqual(pngSize(buffer), { width: 1360, height: 600 });
});

test("build card still draws when no picture can be loaded and details are hidden", async () => {
  const buffer = await generateBuildCard(
    sampleCharacter({ artKey: null, talents: null, maxLevel: null, weapon: { ...sampleCharacter().weapon, name: null } }),
    { uid: "123456789", nickname: "Traveler" },
    true,
    { fetchImage: async () => null },
  );
  assert.deepEqual(pngSize(buffer), { width: 1360, height: 600 });
});

test("artwork addresses need the short art name", () => {
  assert.deepEqual(artUrls({ artKey: null }), []);
  const urls = artUrls({ artKey: "Ayaka" });
  assert.ok(urls.every((u) => u.endsWith("UI_Gacha_AvatarImg_Ayaka.png")));
});

test("weapon summary falls back to the weapon type from the icon", () => {
  const named = weaponSummary(sampleCharacter());
  assert.match(named, /^Mistsplitter Reforged · R1 · Lv\. 90\/90 · ATK 674 · /);
  const unnamed = weaponSummary(sampleCharacter({ weapon: { ...sampleCharacter().weapon, name: null } }));
  assert.match(unnamed, /^Sword · R1/);
});

test("Enka data: constellations, max level, talents, weapon name and art name", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    if (u.endsWith("/avatar/10000002")) return json({ data: { name: "Kamisato Ayaka", icon: "UI_AvatarIcon_Ayaka" } });
    if (u.endsWith("/weapon")) return json({ data: { items: { 11509: { name: "Mistsplitter Reforged", icon: "UI_EquipIcon_Sword_Narukami" } } } });
    return { ok: false, status: 404, json: async () => ({}) };
  };
  try {
    const raw = {
      avatarInfoList: [{
        avatarId: 10000002,
        propMap: { 4001: { val: "89" }, 1002: { val: "6" } },
        fightPropMap: { 2000: 19544, 2001: 2104, 2002: 822, 28: 54, 23: 1.466, 20: 0.408, 22: 2.343, 44: 0.616 },
        talentIdList: [21, 22],
        skillLevelMap: { 10243: 12, 10241: 9, 10242: 11 },
        equipList: [{
          weapon: { level: 90, promoteLevel: 6, affixMap: { 111509: 0 } },
          flat: { icon: "UI_EquipIcon_Sword_Narukami", rankLevel: 5, weaponStats: [{ appendPropId: "FIGHT_PROP_BASE_ATTACK", statValue: 674 }] },
        }],
      }],
    };
    const [c] = await parseCharacters(raw);
    assert.equal(c.name, "Kamisato Ayaka");
    assert.equal(c.artKey, "Ayaka");
    assert.equal(c.icon, "UI_AvatarIcon_Ayaka");
    assert.equal(c.level, 89);
    assert.equal(c.maxLevel, 90);
    assert.equal(c.constellations, 2);
    assert.deepEqual(c.talents, [9, 11, 12]);
    assert.equal(c.weapon.name, "Mistsplitter Reforged");
    assert.equal(c.weapon.maxLevel, 90);
    assert.equal(c.weapon.refinement, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Enka data: a failed lookup gives plain fallbacks and no art name", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  try {
    const [c] = await parseCharacters({
      avatarInfoList: [{ avatarId: 10009999, propMap: { 4001: { val: "50" } }, fightPropMap: {}, equipList: [] }],
    });
    assert.equal(c.name, "Character #10009999");
    assert.equal(c.artKey, null);
    assert.equal(c.talents, null);
    assert.equal(c.maxLevel, null);
    assert.equal(c.constellations, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});
