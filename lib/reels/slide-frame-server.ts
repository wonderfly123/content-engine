import { livePictureRender, PICTURES_RENDERING } from "./picture-render-rules";
import { parseSlideFrame, postFrameOf } from "./slide-frame";
import { SLIDES_CHANGED } from "./slide-order";
import { updateUploadedCut } from "./stores/cloud";
import { inFirstReview } from "./stores/refusals";
import { isPictureKind, type CutScope, type ReelCutView } from "./stores/types";

/**
 * Saves one slide's zoom and place on the row under its lock (same version, no history entry, like a text edit), or
 * clears it (`frame` null, or nothing to store: zoom 1 on a picture that fills the frame, or zoom 1 centred). Only in
 * Review and edit, and not while the pictures are being rendered. The numbers are clamped for the slide's own picture
 * and the post's frame (lib/reels/slide-frame.ts); Accept burns the frame into the slide's copy.
 */
export async function saveSlideFrame(scope: CutScope, ref: string, file: string, frame: { zoom: number; x: number; y: number } | null, admin: boolean): Promise<ReelCutView> {
  // Non-numbers are refused before the row is touched; the clamping needs the slide's picture, under the lock.
  if (frame) parseSlideFrame(frame);
  return updateUploadedCut(scope, ref, (c) => {
    if (!isPictureKind(c.kind)) throw new Error("Only a carousel or picture post has pictures to zoom.");
    if (!inFirstReview(c.stage)) throw new Error("This cut is not waiting for review.");
    if (livePictureRender(c, new Date())) throw new Error(PICTURES_RENDERING);
    const slide = c.slides?.find((s) => s.file === file);
    if (!slide) throw new Error(SLIDES_CHANGED);
    const parsed = frame ? parseSlideFrame(frame, slide, postFrameOf(c)) : null;
    const next = { ...(c.slideFrame ?? {}) };
    if (parsed) next[file] = parsed;
    else delete next[file];
    if (Object.keys(next).length) c.slideFrame = next;
    else delete c.slideFrame;
  }, admin);
}
