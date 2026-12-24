import { cleanUsername, isUsername } from "@/lib/publishing/collaborators";

/** First path segments of instagram.com that are pages, not profiles. */
const NOT_PROFILES = new Set(["p", "reel", "reels", "tv", "stories", "explore", "accounts", "direct"]);

/**
 * The username in what a person typed: "name", "@name" or a pasted instagram.com profile link.
 * Null for anything else, a link to a single post or reel included. Pure.
 */
export function parseHandleInput(raw: string): string | null {
  let value = raw.trim();
  const link = /^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([^?#]*)/i.exec(value);
  if (link) {
    const first = link[1].split("/").filter(Boolean)[0] ?? "";
    if (NOT_PROFILES.has(first.toLowerCase())) return null;
    value = first;
  }
  const handle = cleanUsername(value);
  return isUsername(handle) ? handle : null;
}
