import { SlashCommandBuilder, AttachmentBuilder } from "discord.js";
import { getUid } from "../db/uidStore.js";
import { fetchProfile, parsePlayerInfo, parseCharacters } from "../utils/enka.js";
import { rateTotalCV } from "../utils/genshinData.js";
import { generateBuildCard, weaponSummary, noEmoji } from "../utils/buildCard.js";
import { card } from "../ui/kit.js";

export const data = new SlashCommandBuilder()
  .setName("build")
  .setDescription("Generate a character build card from your showcase.")
  .addStringOption(o =>
    o.setName("character")
      .setDescription("Character name (from your showcase)")
      .setRequired(true)
      .setAutocomplete(true)
  )
  .addBooleanOption(o =>
    o.setName("hide_details")
      .setDescription("Redact your UID and username from the build card")
      .setRequired(false)
  )
  .addUserOption(o =>
    o.setName("user")
      .setDescription("View another registered user's build")
      .setRequired(false)
  );

export async function autocomplete(interaction) {
  const target   = interaction.options.getUser("user") || interaction.user;
  const uid      = getUid(target.id);
  if (!uid) return interaction.respond([]);

  try {
    const raw        = await fetchProfile(uid);
    const characters = await parseCharacters(raw);
    const focused    = interaction.options.getFocused().toLowerCase();
    const choices    = characters
      .filter(c => c.name.toLowerCase().includes(focused))
      .slice(0, 8)
      .map(c => ({ name: `${c.name} (Lv.${c.level})`, value: c.name }));
    await interaction.respond(choices);
  } catch {
    await interaction.respond([]);
  }
}

export async function execute(interaction) {
  await interaction.deferReply();

  const charName   = interaction.options.getString("character");
  const normalizedQuery = charName.trim().toLowerCase();
  const hideDetails = interaction.options.getBoolean("hide_details") ?? false;
  const target     = interaction.options.getUser("user") || interaction.user;
  const uid        = getUid(target.id);

  if (!uid) {
    return interaction.editReply({
      content: target.id === interaction.user.id
        ? "❌ You haven't registered your UID yet. Use **/register** first!"
        : `❌ ${target.username} hasn't registered a UID yet.`,
      allowedMentions: { parse: [] },
    });
  }

  let raw;
  try { raw = await fetchProfile(uid); }
  catch (err) { return interaction.editReply({ content: `❌ ${err.message}` }); }

  const p          = parsePlayerInfo(raw);
  const characters = await parseCharacters(raw);

  const exactMatches = characters.filter(c => c.name.toLowerCase() === normalizedQuery);
  const prefixMatches = characters.filter(c => c.name.toLowerCase().startsWith(normalizedQuery));
  const containsMatches = characters.filter(c => c.name.toLowerCase().includes(normalizedQuery));

  const candidatePool = exactMatches.length
    ? exactMatches
    : (prefixMatches.length ? prefixMatches : containsMatches);

  if (candidatePool.length > 1) {
    const suggestions = candidatePool.slice(0, 8).map(c => c.name).join(", ");
    return interaction.editReply({
      content: `❌ Multiple characters match "${charName}". Please use a more specific name: ${suggestions}`,
      allowedMentions: { parse: [] },
    });
  }

  const character = candidatePool[0];

  if (!character) {
    const names = characters.map(c => c.name).join(", ");
    return interaction.editReply({
      content: `❌ Character not found in showcase. Available: ${names}`,
      allowedMentions: { parse: [] },
    });
  }

  let imageBuffer = null;
  try {
    imageBuffer = await generateBuildCard(character, p, hideDetails);
  } catch (err) {
    console.error("Canvas build card error:", err.message);
  }

  const rating = noEmoji(rateTotalCV(character.totalCV));
  const title  = `${character.name} · C${character.constellations || 0}`;
  const sub    = hideDetails ? null : `${p.nickname} · AR ${p.ar}`;
  const footer = `Total CV ${character.totalCV} · ${rating} · Data by Enka.Network`;

  // Picture available: heading, the card, one dim line.
  if (imageBuffer) {
    const safeName = character.name.replace(/[^a-zA-Z0-9_]/g, "_");
    const file = `${safeName}_build.png`;
    const attachment = new AttachmentBuilder(imageBuffer, { name: file });
    return interaction.editReply({
      ...card({
        title,
        sub,
        image: `attachment://${file}`,
        alt: `${character.name} build card`,
        footer,
      }),
      files: [attachment],
    });
  }

  // No picture (drawing failed): three short text lines instead.
  return interaction.editReply(card({
    title,
    sub,
    lines: [
      `HP ${Math.round(character.hp).toLocaleString("en-US")} · ATK ${Math.round(character.atk).toLocaleString("en-US")} · DEF ${Math.round(character.def).toLocaleString("en-US")} · EM ${Math.round(character.em)}`,
      `CR ${character.critRate}% · CD ${character.critDmg}% · ER ${character.er}%`,
      weaponSummary(character),
    ],
    footer,
  }));
}
