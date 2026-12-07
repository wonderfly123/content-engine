import { brandTextPalette } from "./brand-text-color";
import { livePictureRender, PICTURES_RENDERING } from "./picture-render-rules";
import { parseSlideText } from "./slide-text";
import { SLIDES_CHANGED } from "./slide-order";
import { updateUploadedCut } from "./stores/cloud";
import { inFirstReview } from "./stores/refusals";
import { isPictureKind, type CutScope, type ReelCutView } from "./stores/types";

export const NOT_A_PICTURE = "Only a carousel or picture post has text on its slides.";

/**
 * Saves one slide's text on the row under its lock (same version, no history entry, like a caption edit), or clears it
 * (`block` null or empty words). Only in Review and edit, and not while the text is being put on the pictures. The
 * numbers are clamped and the colour must be one of the brand's palette (lib/reels/slide-text.ts).
 */
export async function saveSlideText(
  scope: CutScope,
  ref: string,
  file: string,
  block: { text: string; x: number; y: number; size: number; width: number; color: string } | null,
  admin: boolean,
): Promise<ReelCutView> {
  const parsed = block ? parseSlideText(block, await brandTextPalette(scope.brandId, scope.slug)) : null;
  return updateUploadedCut(scope, ref, (c) => {
    if (!isPictureKind(c.kind)) throw new Error(NOT_A_PICTURE);
    if (!inFirstReview(c.stage)) throw new Error("This cut is not waiting for review.");
    if (livePictureRender(c, new Date())) throw new Error(PICTURES_RENDERING);
    if (!c.slides?.some((s) => s.file === file)) throw new Error(SLIDES_CHANGED);
    const next = { ...(c.slideText ?? {}) };
    if (parsed) next[file] = parsed;
    else delete next[file];
    if (Object.keys(next).length) c.slideText = next;
    else delete c.slideText;
  }, admin);
}
