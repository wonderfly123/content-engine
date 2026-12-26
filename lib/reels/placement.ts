/**
 * Where a finished video goes on Instagram ("Where it goes" in Final review). It is the `mode` of an approval:
 * the three older values keep their meaning ("normal" is Reels and grid), and two are new.
 *
 *   normal        Reels and grid   a Reel, also shown on the profile grid (what posting a Reel always did)
 *   reels-only    Reels tab only   a Reel with share_to_feed=false: not on the grid
 *   trial-manual  Trial Reel       shown to non-followers only, graduated by hand
 *   trial-auto    Trial Reel       the same, graduated by Instagram when it does well
 *   story         Story            a 24-hour Story (media_type=STORIES): no caption, no cover
 *
 * Safe for the browser: no server imports.
 */
import { checkCollaborators } from "@/lib/publishing/collaborators";
import { storyProblem } from "@/lib/publishing/story-limits";

export const REEL_MODES = ["trial-manual", "trial-auto", "normal", "reels-only", "story"] as const;
export type ReelMode = (typeof REEL_MODES)[number];

/** What a mode means for the draft: its format, trial graduation, and whether a Reel stays off the grid. */
export function modeDetails(mode: ReelMode): { format: "reel" | "story"; trial: "manual" | "auto" | null; reelsOnly: boolean } {
  return {
    format: mode === "story" ? "story" : "reel",
    trial: mode === "trial-auto" ? "auto" : mode === "trial-manual" ? "manual" : null,
    reelsOnly: mode === "reels-only",
  };
}

/** The `drafts.meta_json` fields a mode sets. A draft without `reelsOnly` is a Reel on the grid, as before. */
export function modeMeta(mode: ReelMode, collaborators: string[] = []): { trialReel: "manual" | "auto" | null; reelsOnly?: true; collaborators?: string[] } {
  const d = modeDetails(mode);
  const base = d.reelsOnly ? { trialReel: null, reelsOnly: true as const } : { trialReel: d.trial };
  return collaborators.length > 0 && mode !== "story" ? { ...base, collaborators } : base;
}

/**
 * The collaborators for a post, cleaned, or the problem in plain words. A video's mode decides (a Story cannot have
 * collaborators); a picture piece has no mode and always can. No list means none.
 */
export function collaboratorsFor(mode: ReelMode | undefined, list: readonly string[] | undefined): { ok: true; names: string[] } | { ok: false; problem: string } {
  const checked = checkCollaborators(list);
  if (checked.ok && mode === "story" && checked.names.length > 0) return { ok: false, problem: "A Story can't have collaborators. Instagram only allows them on Reels, pictures and carousels." };
  return checked;
}

/** Why this video cannot be scheduled the way the person chose, in plain words; null when it can. */
export function modeProblem(mode: ReelMode | undefined, video: { seconds?: number | null; sizeBytes?: number | null }): string | null {
  return mode === "story" ? storyProblem(video) : null;
}

export interface PlacementOption {
  value: ReelMode;
  label: string;
  help: string;
}

/** The choices in Final review, in the order shown. The two trial values are one choice with a sub-choice. */
export const PLACEMENT_OPTIONS: PlacementOption[] = [
  { value: "normal", label: "Reels and grid", help: "A normal Reel. It shows in the Reels tab and on your profile grid." },
  { value: "reels-only", label: "Reels tab only", help: "A Reel that stays off your profile grid. It can only appear in the Reels tab." },
  { value: "trial-manual", label: "Trial Reel", help: "Shown only to people who don't follow you yet, and not on your grid." },
  { value: "story", label: "Story", help: "Shows for 24 hours, then disappears. A Story has no caption and no cover." },
];

/** How a scheduled cut reads on its page ("Trial Reel", "Story", ...). A cut with no placement is a Reel on the grid. */
export function placementLabel(cut: { trial?: "manual" | "auto" | null; placement?: "reels-only" | "story" | null; platform?: "tiktok" }): string {
  if (cut.platform === "tiktok") return "TikTok";
  if (cut.placement === "story") return "Story";
  if (cut.trial) return cut.trial === "auto" ? "Trial Reel, graduates automatically" : "Trial Reel, you graduate it";
  return cut.placement === "reels-only" ? "Reel in the Reels tab only" : "Reel on the Reels tab and grid";
}

/** The cut fields a mode sets once the post is made (the cut's own record of the choice). */
export function cutFieldsFor(mode: ReelMode, collaborators?: string[]): { trial: "manual" | "auto" | null; placement: "reels-only" | "story" | null; collaborators?: string[] } {
  const d = modeDetails(mode);
  const placement: "reels-only" | "story" | null = mode === "story" ? "story" : d.reelsOnly ? "reels-only" : null;
  const fields = { trial: d.trial, placement };
  // Given a list (even an empty one), the cut's own record is set to it: an empty list clears an earlier one.
  return collaborators === undefined ? fields : { ...fields, collaborators: mode !== "story" && collaborators.length > 0 ? collaborators : undefined };
}

/** "Collab with @a, @b" for a scheduled cut that has collaborators; null when it has none. */
export function collabLabel(cut: { collaborators?: string[] | null }): string | null {
  return cut.collaborators?.length ? `Collab with ${cut.collaborators.map((n) => `@${n}`).join(", ")}` : null;
}

/** "Tagged @a, @b" ("Mentions @a, @b" on a Story) for a scheduled cut with people tagged; null when it has none. */
export function tagsLabel(cut: { userTags?: string[] | null; placement?: "reels-only" | "story" | null }): string | null {
  return cut.userTags?.length ? `${cut.placement === "story" ? "Mentions" : "Tagged"} ${cut.userTags.map((n) => `@${n}`).join(", ")}` : null;
}

/** Records the people tagged on the cut once the post is made: a list sets it, an empty list clears it. */
export function setCutUserTags(cut: { userTags?: string[] }, names: readonly string[]): void {
  if (names.length > 0) cut.userTags = [...names];
  else delete cut.userTags;
}
