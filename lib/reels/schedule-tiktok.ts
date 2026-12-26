/**
 * Scheduling a finished video to TikTok instead of Instagram (the `tiktok` choices on POST /api/reels/schedule). One
 * post goes to one place: a cut on the calendar for TikTok can go to Instagram after it is unscheduled, or the other
 * way round. TikTok gets the video, its caption and a cover frame; the Instagram-only choices are refused, not dropped.
 *
 * Safe for the browser: no server imports.
 */
import type { ReelMode } from "./placement";

export const TIKTOK_VIDEO_ONLY = "Only a video can go to TikTok. Pictures and carousels go to Instagram.";
export const TIKTOK_NO_PEOPLE = "Collaborators and tagged people are for Instagram. Remove them to post to TikTok.";
export const TIKTOK_NO_MODE = "Reels, trials and Stories are for Instagram. A TikTok post has no such choice.";

/** Why these choices cannot go to TikTok, in plain words; null when they can. A form may send the empty ones. */
export function tiktokChoiceProblem(input: { mode?: ReelMode; collaborators?: readonly string[]; userTags?: readonly string[] }): string | null {
  if (input.mode !== undefined && input.mode !== "normal") return TIKTOK_NO_MODE;
  return input.collaborators?.length || input.userTags?.length ? TIKTOK_NO_PEOPLE : null;
}
