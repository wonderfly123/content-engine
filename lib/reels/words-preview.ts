/**
 * What Review and edit draws over the video, so words are never seen twice. The video may already have the opening text
 * or captions in its picture. While the reviewer's choices equal those, the plain video plays and nothing is drawn over
 * them. As soon as they differ, the cut plays from the clean library footage with the new words drawn on it; where that
 * is not possible yet, the changed words are not drawn and a sentence says when they will be on the video. Pure: no
 * node imports, bundled for the browser.
 */
import { MAX_JOB_CAPTION_LINES, captionStyleOf, sameCaptions, type CaptionStyle, type CaptionWindow, type ResolvedCaptions } from "./captions";
import { cutText, textDiffers } from "./cloud-clips";
import { parseHookPlacement, type HookPlacement } from "./hook-placement";
import type { CutText } from "./stores/types";
import type { HookStyle } from "./text-style";

export const WORDS_AFTER_ACCEPT = "The new words will be on the video after Accept.";

/** The opening text the page has chosen, in the form the video's is recorded in (null for none). */
export function draftText(hook: string, placement: HookPlacement, style: HookStyle, cutSeconds: number): CutText | null {
  const value = hook.trim();
  return value ? cutText(value, parseHookPlacement(placement, cutSeconds) ?? placement, style) : null;
}

/** The captions the page has chosen, over the cut's current clips (as resolveCaptions works them out on the server). */
export function draftCaptions(windows: readonly CaptionWindow[], draft: { on: boolean; style: CaptionStyle; texts: readonly string[] }): ResolvedCaptions | null {
  if (!draft.on) return null;
  const lines = windows
    .map((w) => ({ from: w.from, to: w.to, text: (draft.texts[w.line] ?? "").trim() }))
    .filter((l) => l.text !== "")
    .slice(0, MAX_JOB_CAPTION_LINES);
  return lines.length ? { lines, ...captionStyleOf(draft.style) } : null;
}

export interface WordsPreview {
  /** Play from the library footage: the video's own words are not what the page has now. */
  live: boolean;
  /** The opening text chosen is exactly the one in the video. */
  hookInVideo: boolean;
  /**
   * The opening text's box is there to click and move but its words are not drawn: the video on screen has opening text
   * in it already (the same words, or old ones that the new ones must not be drawn over).
   */
  hookGhost: boolean;
  captionsGhost: boolean;
  /** Why the new words are not shown, or null. */
  note: string | null;
}

export function wordsPreview(input: {
  text: CutText | null;
  videoText: CutText | null | undefined;
  captions: ResolvedCaptions | null;
  videoCaptions: ResolvedCaptions | null | undefined;
  /** The library footage is ready to play. */
  playable: boolean;
}): WordsPreview {
  const { text, videoText, captions, videoCaptions, playable } = input;
  const textStale = Boolean(videoText) && textDiffers(text, videoText!);
  const stale = textStale || (Boolean(videoCaptions) && !sameCaptions(captions, videoCaptions));
  const live = stale && playable;
  return {
    live,
    hookInVideo: Boolean(videoText) && !textStale,
    hookGhost: !live && Boolean(videoText),
    captionsGhost: !live && Boolean(videoCaptions),
    note: stale && !live ? WORDS_AFTER_ACCEPT : null,
  };
}
