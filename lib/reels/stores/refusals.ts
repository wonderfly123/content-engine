/**
 * The plain refusals for actions a cut cannot offer here, and which stages count as the first review. Kept apart from
 * ./review.ts so the cloud render code (lib/reels/cloud-render.ts, lib/reels/cloud-accept.ts) can use them without an
 * import cycle; ./review.ts re-exports both.
 */

/** The refusals for actions a cut cannot offer here (no local files, or no clip list, on this server). */
export const NEEDS_LOCAL = {
  clips: "Edit clips is not available for this cut here: its clip list is not on this computer. Trim it, or send it back with a note.",
  clipNotes: "Notes pinned to clips are not available for this cut here. Use the overall note.",
  voice: "A voice-over cannot be added to this cut here: its files are not on this computer. Send it back with a note instead.",
  hook: "Opening text cannot be changed for this cut here: its files are not on this computer. Send it back with a note instead.",
  thumb: "This cut has no clips to show here.",
  pictureClips: "Notes pinned to clips are not available for a carousel or picture post. Use the overall note.",
  pictureEdit: "A carousel or picture post has no video, so it cannot be trimmed and takes no voice-over or opening text. Accept it as it is, or send it back with a note.",
  files: "This cut's files are not on this computer.",
} as const;

/** Why a cut uploaded without its clip list offers no voice-over or opening text (the view's `extrasNote`). */
export const NO_CLIP_LIST_EXTRAS = "Voice-over and opening text are not available for this cut: it was uploaded without its clip list. Send it back with a note instead.";

export const inFirstReview = (stage: string): boolean => stage === "cut_review" || stage === "voiceover";
