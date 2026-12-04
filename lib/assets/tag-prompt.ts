/**
 * The tagger's instructions: how to write the title and description, the brand's exact spelling, and the fixed tag list. Pure. Changing the text below changes PROMPT_VERSION, which is how a re-tag knows what is stale.
 */
import { createHash } from "node:crypto";
import { DEFAULT_VOCABULARY, type TagVocabulary } from "./tag-vocabulary";

const DEFAULT_RULE_VOCAB = DEFAULT_VOCABULARY;

export const TOOL_NAME = "record_asset";
/** The tagging model unless ASSET_TAG_MODEL says otherwise. */
export const DEFAULT_TAG_MODEL = "claude-haiku-4-5-20251001";
/** The model in use, read at call time so a run can be pointed at another one without a deploy. */
export const activeTagModel = (): string => process.env.ASSET_TAG_MODEL?.trim() || DEFAULT_TAG_MODEL;
export const MAX_AI_TAGS = 8;
export const MAX_SUGGESTED = 3;

export const TITLE_RULES = [
  "TITLE AND DESCRIPTION. The title is 2 to 6 words naming what the shot shows (for example \"Pouring Drinks At A Rooftop Bar\", \"Stand Setup At Dusk\"). It must NOT contain the brand's own name: the brand is already the context, so a word spent on it is wasted. Partner and client names readable on signage are fine in the title and description.",
  "The description (the caption field) is 2 to 3 plain sentences, about 30 to 60 words. It is searched later without the picture or the tags beside it, so it must stand on its own. Say what is happening, who is in it (roles such as guest, bartender, staff member, never names), where it is, anything readable that matters (a client's logo, wording on signage, what is being served), and end with one clause on what the shot is good for (for example \"good for an opening shot of a brand activation\"). Name the product and the event setting in words (the product being served, the kind of event) even when a tag says the same. No hashtags, no hype, no personal names.",
  "Put anything a reviewer should know in agent_notes (empty if nothing): children clearly being the subject, an unsafe or compromising scene, or real doubt about what is shown.",
].join("\n");

/**
 * Brand-neutral rules that make the picture outrank the context. Nothing here names a brand's product, uniform or stand:
 * the brand's name is interpolated, and what its product, staff and stand look like comes from the tag meanings in
 * config/tagging/<brand>.json (or none, for a brand on the generic list).
 */
export function evidenceRules(brandName: string | null, v: TagVocabulary): string {
  const brand = brandName?.trim() || "the brand";
  const own = brandName?.trim() ? (/s$/i.test(brand) ? `${brand}'` : `${brand}'s`) : "the brand's";
  // Timelapse is a tag only, never a camera movement: a sped-up clip's camera is still read as it looks.
  const timelapse = `${v.has("timelapse") ? "The timelapse tag only when motion is visibly sped up between frames, or the file name says timelapse or ends in -10x; never on a static shot. " : ""}A sped-up clip's camera movement is static, handheld, pan or tracking, as it actually looks. `;
  return [
    "EVIDENCE. The frames are the only evidence; the picture outranks everything else you are told.",
    "- The event name, client, type and any notes are background, for spelling names correctly and telling roles apart. They never justify a tag, a title or a sentence. Footage filmed away from the event (a house, garage, workshop, kitchen, car or van interior, road, shop, laptop screen) is described as exactly that, never as the event itself.",
    `- A tag or sentence about ${own} product only when that product is actually visible in a frame. Look-alike objects (cups, glasses, mugs, pouches, balloons, floats, pots, desserts, cards) are not the product unless a tag's meaning says so.`,
    "- A tag for a logo or branding only when the mark is visibly on the product itself. A logo on a sign, vehicle, stand, banner or shirt is not on the product.",
    "- A tag or title naming an action (preparing, handing over, reacting, serving, pouring, dancing) only when the action is visible: a handoff needs the recipient in frame, and preparing needs hands or tools on the product.",
    `- Our staff are people in ${own} uniform or working ${own} stand or station. The client's own hosts, and people in a matching uniform that is not ${own}, are the client's team. Attendees, including anyone with a badge or lanyard and no uniform, are guests. Caterers, bartenders, performers, DJs, musicians and other vendors get no role tag.`,
    `- A stand, booth or station tag only when ${own} own stand is in frame, not other exhibitors, vendor tables, DJ booths, store counters, signs, walls or walkways.`,
    `- Copy a brand or logo name into the title or description only when it is legible in a frame. When a mark is unreadable, say "a stamped logo" or "a printed logo". Never name the brand's logo unless the frame shows it.`,
    "- Do not state counts of people, specific tools, props, weather or signage wording unless plainly visible. When unsure, leave it out.",
    `- Setting is indoor only with walls and a ceiling; tents, pergolas, umbrellas and covered patios are outdoor. Time of day is night when the scene is dark, and golden hour only for real low sun, never coloured stage or venue lighting. A pool or beach tag only when water or sand is visible. ${timelapse}A crowd needs roughly ten or more people. Overhead and aerial only for true top-down or drone views.`,
    `- When no product, staff, stand or branding of ${brand} is visible in the frames (venue, scenery, stage, crowd, travel, other vendors), give no product, role or action tags${v.has("b-roll") ? ", use the b-roll tag" : ""}, and make the title say what is actually shown.`,
  ].join("\n");
}

export function vocabularyBlock(v: TagVocabulary): string {
  const hasMeanings = Object.keys(v.meanings).length > 0;
  return [
    `TAGS. Choose up to ${MAX_AI_TAGS} tags for what is clearly visible, ONLY from this fixed list, written exactly as shown. Use none if nothing fits; fewer, accurate tags beat many. Never invent a tag and never use a synonym of one.`,
    ...Object.entries(v.groups).flatMap(([group, terms]) => (hasMeanings ? [`  ${group}:`, ...terms.map((t) => `  - ${t}${v.meaningOf(t) ? `: ${v.meaningOf(t)}` : ""}`)] : [`  ${group}: ${terms.join(" | ")}`])),
    ...(hasMeanings
      ? [
          "Apply a tag only when its meaning is clearly met by what is visible. When unsure, leave it off. Most files get 2 to 4 tags; zero is acceptable.",
          "A tag's meaning is a strict test, not a topic: do not use a tag just because the shot is near the subject it names.",
        ]
      : []),
    `If something important is missing from the list, name it in suggested_tags (up to ${MAX_SUGGESTED}, free text, short lowercase). Suggestions are for the owner to review and are never shown as tags.`,
    "Setting, people, time of day and shot type are separate fields: do not repeat them as tags.",
  ].join("\n");
}

export function spellingRule(brandName: string | null): string | null {
  if (!brandName) return null;
  return `BRAND NAME. The brand is spelled exactly "${brandName}". Always spell it that way in the title and description. If signage, packaging or a cup shows a different spelling, do not copy it.`;
}

export function buildSystemPrompt(brandName: string | null, vocabulary: TagVocabulary): string {
  return [
    "You catalog photos and video frames for a brand's marketing library so the team can find and reuse them. You describe only what is visible; you are not writing ad copy.",
    "RULES.",
    "- Never name a person, even if a name is readable on a sign, shirt or cup. Say guest, bartender, staff member, kid, adult.",
    "- Readable partner or brand names on signage are fine in the description, never guessed ones.",
    "- Never use file names, camera names or numbers as tags.",
    spellingRule(brandName),
    vocabularyBlock(vocabulary),
    evidenceRules(brandName, vocabulary),
    TITLE_RULES,
    `Answer by calling the ${TOOL_NAME} tool once.`,
  ]
    .filter((x): x is string => !!x)
    .join("\n");
}

/** Identifies the instructions without the brand's name or list: bump the text above and this changes. */
export const PROMPT_VERSION = createHash("sha256").update([TITLE_RULES, evidenceRules("{brand}", DEFAULT_RULE_VOCAB), TOOL_NAME, "evidence-v1", String(MAX_AI_TAGS)].join("\n")).digest("hex").slice(0, 8);

/** The tagging's version for one brand: its prompt, its list and (when not the default) its model. */
export const tagVersion = (v: TagVocabulary): string => {
  const model = activeTagModel();
  // The default model adds nothing, so files tagged before the override existed stay current; any other model is its own version.
  return `${PROMPT_VERSION}-${v.hash}${model === DEFAULT_TAG_MODEL ? "" : `-${model}`}`;
};

const lev = (a: string, b: string): number => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};

/**
 * Puts the brand's own first word back in a title or caption when the model copied a one-letter misspelling off
 * signage ("Windansea" for "Windandsea"). Only whole words of 6+ letters within one edit of it are changed.
 */
export function applyBrandSpelling(text: string, brandName: string | null): string {
  const word = brandName?.match(/[A-Za-z]{6,}/)?.[0];
  if (!word) return text;
  const want = word.toLowerCase();
  return text.replace(/[A-Za-z]{5,}/g, (w) => (w !== word && w.toLowerCase() !== want ? (lev(w.toLowerCase(), want) <= 1 ? word : w) : w.toLowerCase() === want ? word : w));
}

/**
 * Takes the brand's own name out of a title (the prompt asks the model not to use it; this is the backstop): the full
 * name, then its first word with the one-letter misspellings applyBrandSpelling knows. Keeps the title when removing
 * the name would leave nothing.
 */
export function stripBrandName(title: string, brandName: string | null): string {
  const word = brandName?.match(/[A-Za-z]{6,}/)?.[0];
  if (!word || !brandName) return title;
  const fixed = applyBrandSpelling(title, brandName);
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const without = fixed
    .replace(new RegExp(`\\b${esc(brandName.trim())}\\b(?:'s)?`, "gi"), " ")
    .replace(new RegExp(`\\b${esc(word)}\\b(?:'s)?`, "gi"), " ")
    .replace(/\s+/g, " ")
    .trim();
  return without ? without.charAt(0).toUpperCase() + without.slice(1) : title;
}
