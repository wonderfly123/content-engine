/**
 * Instagram user tags: the accounts tagged *in* a post ("Tag people" in Final review). Each tagged account gets a
 * notification; the post does not show on their profile grid (that is "Collab with"). Instagram takes up to 20 on a
 * Reel, a single picture or a carousel; a Story cannot have them. A tagged account must exist and be public, or
 * Instagram refuses the post.
 *
 * How they go to the Graph API (`user_tags` on the media container, a JSON array):
 *   Reel           [{ username }]             no position
 *   Single picture [{ username, x, y }]       x and y from 0 to 1 (where the tag sits on the picture)
 *   Carousel       on the first slide's child container, shaped as for a single picture
 *
 * Safe for the browser: no server imports.
 */
import { cleanUsername, isUsername } from "./collaborators";

export const MAX_USER_TAGS = 20;

export type UserTagsResult = { ok: true; names: string[] } | { ok: false; problem: string };

/**
 * Cleans a list of usernames to tag: trims, drops a leading `@`, lowercases, and leaves out blanks and repeats.
 * Returns the clean list (empty is fine: nobody tagged), or the problem in plain words.
 */
export function checkUserTags(list: readonly string[] | null | undefined): UserTagsResult {
  const names: string[] = [];
  for (const raw of list ?? []) {
    const name = cleanUsername(raw);
    if (!name || names.includes(name)) continue;
    if (!isUsername(name)) {
      return { ok: false, problem: `"${raw.trim()}" is not an Instagram username. Use letters, numbers, periods and underscores, up to 30, with no period at the start or end.` };
    }
    names.push(name);
  }
  if (names.length > MAX_USER_TAGS) return { ok: false, problem: `Instagram allows up to ${MAX_USER_TAGS} people tagged on a post.` };
  return { ok: true, names };
}

/** The tags for a post, or the problem. A Story cannot have them; a picture piece (no `story`) always can. */
export function userTagsFor(story: boolean, list: readonly string[] | undefined): UserTagsResult {
  const checked = checkUserTags(list);
  if (checked.ok && story && checked.names.length > 0) return { ok: false, problem: "A Story can't have people tagged. Instagram only allows tags on Reels, pictures and carousels." };
  return checked;
}

/** Reads a saved `meta_json.userTags` and checks it again (the publish step): the clean list, or why it cannot be used. */
export function userTagsOf(saved: unknown): { userTags: string[]; userTagsProblem: string | null } {
  if (saved === undefined || saved === null) return { userTags: [], userTagsProblem: null };
  if (!Array.isArray(saved) || saved.some((n) => typeof n !== "string")) return { userTags: [], userTagsProblem: "The saved tagged people are not a list of usernames." };
  const checked = checkUserTags(saved as string[]);
  return checked.ok ? { userTags: checked.names, userTagsProblem: null } : { userTags: [], userTagsProblem: checked.problem };
}

/** The `drafts.meta_json` field for the tags: left out when there are none or the post is a Story. */
export function userTagsMeta(story: boolean, names: readonly string[]): { userTags?: string[] } {
  return names.length > 0 && !story ? { userTags: [...names] } : {};
}

export interface PositionedTag {
  username: string;
  x: number;
  y: number;
}

/**
 * Where each tag sits on a picture. There is no position picker: tags go near the middle, spread a little in a grid
 * so they do not sit on top of each other. Values stay inside 0..1.
 */
export function positionTags(names: readonly string[]): PositionedTag[] {
  if (names.length === 1) return [{ username: names[0], x: 0.5, y: 0.5 }];
  const cols = Math.min(4, Math.ceil(Math.sqrt(names.length)));
  const rows = Math.ceil(names.length / cols);
  const step = 0.12;
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return names.map((username, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    return { username, x: round(0.5 + (col - (cols - 1) / 2) * step), y: round(0.5 + (row - (rows - 1) / 2) * step) };
  });
}

/** The `user_tags` value for a container, or null when there are no tags. A video takes no position. */
export function userTagsParam(names: readonly string[] | null | undefined, media: "video" | "image"): string | null {
  const clean = (names ?? []).filter((n) => n.trim() !== "");
  if (clean.length === 0) return null;
  return JSON.stringify(media === "video" ? clean.map((username) => ({ username })) : positionTags(clean));
}

/** Whether Instagram's error is about a tagged account (a private, missing or misspelled username). */
export function isUserTagError(message: string): boolean {
  return /user[_ ]?tag|tagged|tag(ged)? user|username/i.test(message);
}

/** The plain-words message for a container that failed because of a tag. */
export const USER_TAG_PROBLEM =
  "Instagram refused one of the tagged people. Check each username is spelled right and the account is public (private accounts can't be tagged), or remove the tag, then try again.";
