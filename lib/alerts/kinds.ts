/** How alert kinds are treated, and the text they carry. Safe to import from the browser. */
import { PREVIEW_CHARS } from "@/lib/comment-replies/types";

/** Something went wrong. Anything else, a kind this copy of the app has never heard of included, is only a notice. */
const PROBLEMS = new Set(["job_failed", "channel_disconnected", "post_failed", "edit_failed", "clip_not_shrunk", "tagging_failed"]);
export const isProblem = (kind: string): boolean => PROBLEMS.has(kind);

/** The start of a comment on one line. Counted in characters, so an emoji is never cut in half. */
export function previewText(text: string): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return chars.length <= PREVIEW_CHARS ? chars.join("") : `${chars.slice(0, PREVIEW_CHARS - 1).join("").trimEnd()}…`;
}
