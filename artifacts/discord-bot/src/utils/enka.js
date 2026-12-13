import { calcCV, EQUIP_TYPE_NAMES, FIGHT_PROP_KEYS } from "./genshinData.js";

const BASE_URL = "https://enka.network/api/uid";
const HEADERS  = { "User-Agent": "NilouBot/1.0 (Discord Bot)" };
const YATTA_API_BASE = "https://gi.yatta.moe/api/v2/en/avatar";
const YATTA_WEAPON_BASE = "https://gi.yatta.moe/api/v2/en/weapon";
const characterCache = new Map(); // avatarId -> { ok, name, key, at }
const RETRY_MS = 5 * 60_000;       // a failed lookup is retried after 5 minutes
const WEAPON_LIST_MS = 24 * 60 * 60_000;
const ASCENSION_MAX_LEVEL = [20, 40, 50, 60, 70, 80, 90];

// Looks up a character's display name and the short name its artwork files use
// (for example "Ayaka" in UI_Gacha_AvatarImg_Ayaka). A failure is remembered only
// briefly, so a hiccup does not leave "Character #id" on screen until a restart.
async function resolveCharacter(avatarId) {
  const hit = characterCache.get(avatarId);
  if (hit && (hit.ok || Date.now() - hit.at < RETRY_MS)) return hit;

  let entry = { ok: false, name: `Character #${avatarId}`, key: null, at: Date.now() };
  try {
    const res = await fetch(`${YATTA_API_BASE}/${avatarId}`, {
      headers: HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Avatar lookup failed: ${res.status}`);
    const data = (await res.json())?.data;
    if (data?.name) {
      const icon = typeof data.icon === "string" ? data.icon : "";
      const prefix = "UI_AvatarIcon_";
      entry = {
        ok: true,
        name: data.name,
        key: icon.startsWith(prefix) ? icon.slice(prefix.length) : null,
        at: Date.now(),
      };
    }
  } catch {
    // keep the fallback entry
  }
  characterCache.set(avatarId, entry);
  return entry;
}

// Weapon names are not in Enka's reply, only the icon name. The community weapon
// list maps icon name to display name; it is fetched once a day.
let weaponNames = null;      // Map icon -> name
let weaponNamesAt = 0;
let weaponNamesFailedAt = 0;
let weaponNamesLoading = null;

async function loadWeaponNames() {
  if (weaponNames && Date.now() - weaponNamesAt < WEAPON_LIST_MS) return weaponNames;
  if (!weaponNames && Date.now() - weaponNamesFailedAt < RETRY_MS) return null;
  if (weaponNamesLoading) return weaponNamesLoading;

  weaponNamesLoading = (async () => {
    try {
      const res = await fetch(YATTA_WEAPON_BASE, { headers: HEADERS, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Weapon list failed: ${res.status}`);
      const body = await res.json();
      const items = body?.data?.items ?? body?.data ?? {};
      const list = Array.isArray(items) ? items : Object.values(items);
      const map = new Map();
      for (const w of list) {
        if (w?.icon && w?.name) map.set(String(w.icon), String(w.name));
      }
      if (map.size === 0) throw new Error("Weapon list was empty");
      weaponNames = map;
      weaponNamesAt = Date.now();
    } catch {
      weaponNamesFailedAt = Date.now();
    } finally {
      weaponNamesLoading = null;
    }
    return weaponNames;
  })();
  return weaponNamesLoading;
}

async function resolveWeaponName(icon) {
  if (!icon) return null;
  const map = await loadWeaponNames();
  if (!map) return null;
  return map.get(icon) ?? map.get(icon.replace(/_Awaken$/, "")) ?? null;
}

// Talent levels (normal attack, skill, burst) as the base levels from Enka. The
// extra levels some constellations add are not included. Returns null unless
// exactly three levelled talents are present, so a wrong guess never shows.
function readTalents(avatar) {
  const levels = Object.entries(avatar.skillLevelMap || {})
    .map(([id, level]) => [Number(id), Number(level)])
    .filter(([id, level]) => Number.isFinite(id) && Number.isFinite(level))
    .sort((a, b) => a[0] - b[0]);
  return levels.length === 3 ? levels.map(([, level]) => level) : null;
}

function maxLevelFor(promote) {
  const n = Number(promote);
  return Number.isInteger(n) && n >= 0 ? ASCENSION_MAX_LEVEL[Math.min(n, 6)] : null;
}

export async function fetchProfile(uid) {
  const res = await fetch(`${BASE_URL}/${uid}`, { headers: HEADERS });

  if (res.status === 400) throw new Error("Invalid UID format.");
  if (res.status === 404) throw new Error("UID not found. Make sure your profile is public in Genshin Impact.");
  if (res.status === 429) throw new Error("Too many requests. Please try again in a moment.");
  if (res.status === 500) throw new Error("Enka.Network server error. Try again later.");
  if (!res.ok)            throw new Error(`Enka.Network returned status ${res.status}.`);

  const data = await res.json();
  return data;
}

export function parsePlayerInfo(data) {
  const p = data.playerInfo;
  return {
    uid:            data.uid || "Unknown",
    nickname:       p.nickname || "Unknown",
    ar:             p.level || 0,
    worldLevel:     p.worldLevel || 0,
    signature:      p.signature || "",
    achievements:   p.finishAchievementNum || 0,
    abyssFloor:     p.towerFloorIndex || 0,
    abyssLevel:     p.towerLevelIndex || 0,
    theaterFloor:   p.theaterFloorIndex || 0,
    theaterStars:   p.theaterStarCount || 0,
    showcaseIds:    (p.showAvatarInfoList || []).map(a => a.avatarId),
  };
}

export async function parseCharacters(data) {
  if (!data.avatarInfoList) return [];
  return Promise.all(data.avatarInfoList.map(async avatar => {
    const level   = avatar.propMap?.["4001"]?.val || "?";
    const fightProp = avatar.fightPropMap || {};
    const resolved = await resolveCharacter(avatar.avatarId);
    const name    = resolved.name;

    const artifacts = (avatar.equipList || [])
      .filter(e => e.flat?.itemType === "ITEM_RELIQUARY")
      .map(e => {
        const cv        = calcCV(e);
        const equipType = e.flat?.equipType || "";
        const mainStat  = e.flat?.reliquaryMainstat;
        const subStats  = e.flat?.reliquarySubstats || [];
        const setName   = e.flat?.setNameTextMapHash || "";
        const icon      = e.flat?.icon || "";

        return {
          type:     EQUIP_TYPE_NAMES[equipType] || equipType,
          equipType,
          icon,
          cv,
          mainStat: mainStat
            ? { key: mainStat.mainPropId, value: mainStat.statValue }
            : null,
          subStats: subStats.map(s => ({ key: s.appendPropId, value: s.statValue })),
          characterName: name,
          level: parseInt(e.reliquary?.level || 0) - 1,
        };
      });

    const artifactCV = artifacts.reduce((sum, a) => sum + a.cv, 0);

    // ── Weapon parsing ──────────────────────────────────────────────────────────
    const weaponEntry = (avatar.equipList || []).find(e => e.weapon);
    let weapon = null;
    if (weaponEntry) {
      const w = weaponEntry.weapon;
      const flat = weaponEntry.flat;
      const affixValues = Object.values(w.affixMap || {});
      const refinement = affixValues.length > 0 ? affixValues[0] + 1 : 1;
      const weaponName = await resolveWeaponName(flat?.icon);
      weapon = {
        name:      weaponName,
        icon:      flat?.icon || "",
        level:     w.level || 1,
        maxLevel:  maxLevelFor(w.promoteLevel ?? 0),
        rankLevel: flat?.rankLevel || 1,
        refinement,
        stats:     (flat?.weaponStats || []).map(s => ({
          key:   s.appendPropId,
          value: s.statValue,
        })),
      };
    }

    // ── Constellations ────────────────────────────────────────────────────────
    // Enka lists unlocked constellations in talentIdList; talentElemList was the
    // field this code used before and is kept as a fallback.
    const constellations = (avatar.talentIdList || avatar.talentElemList || []).length;

    const critRate = ((fightProp[20] || 0) * 100);
    const critDmg  = ((fightProp[22] || 0) * 100);
    const statsCV  = (critRate * 2) + critDmg;

    // Elemental DMG bonus (highest among elements)
    const elementKeys = [
      { key: 30, name: "Pyro" },      { key: 40, name: "Hydro" },
      { key: 41, name: "Anemo" },    { key: 42, name: "Electro" },
      { key: 43, name: "Dendro" },   { key: 44, name: "Cryo" },
      { key: 45, name: "Geo" },      { key: 46, name: "Physical" },
    ];
    let elementBonus = 0;
    let elementName = "";
    for (const el of elementKeys) {
      const val = (fightProp[el.key] || 0) * 100;
      if (val > elementBonus) { elementBonus = val; elementName = el.name; }
    }

    return {
      avatarId:       avatar.avatarId,
      name,
      level:          parseInt(level),
      maxLevel:       maxLevelFor(avatar.propMap?.["1002"]?.val),
      constellations,
      talents:        readTalents(avatar),
      // artKey is the short name artwork files use, e.g. "Ayaka"; null when unknown.
      artKey:         resolved.key,
      icon:           resolved.key ? `UI_AvatarIcon_${resolved.key}` : `UI_AvatarIcon_${avatar.avatarId}`,
      hp:             fightProp[2000] || fightProp[1] || 0,
      atk:            fightProp[2001] || fightProp[4] || 0,
      def:            fightProp[2002] || fightProp[7] || 0,
      em:             fightProp[28]  || 0,
      er:             ((fightProp[23] || 1) * 100).toFixed(1),
      critRate:       critRate.toFixed(1),
      critDmg:        critDmg.toFixed(1),
      totalCV:        parseFloat(artifactCV.toFixed(1)),
      statsCV:        parseFloat(statsCV.toFixed(1)),
      elementBonus:   elementBonus.toFixed(1),
      elementName,
      artifacts,
      weapon,
    };
  }));
}
