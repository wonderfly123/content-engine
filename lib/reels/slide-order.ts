/**
 * Rearranging a carousel's pictures. The order is the order of `cut.slides`; the cover everywhere (`preview`, `final`,
 * `mediaId`, and the small list picture `thumb`) is the first slide, so a move that changes the first slide moves them too.
 * No file is made or changed: `thumb.jpg` was generated from the old first picture, so it now points at the new first
 * slide's own file (a full-size 4:5 picture, always the right one) and the screens that show it keep working.
 *
 * A slide with its text burned in (`slide.burned`, lib/reels/picture-render.ts) keeps its burned copy when it moves: the
 * text belongs to the picture, not to its place, so nothing has to be burned again. The cover is then the first slide's
 * burned copy (`postedKey`).
 */
// Pure: the slide viewer (a client component) imports this, so nothing server-side may be imported here. The row-lock code is in ./slide-order-server.ts.
import type { SlideFile, UploadedCut } from "./stores/types";

export const NO_SLIDE_ORDER_ON_SCHEDULED = "Unschedule it first to change the order.";
export const SLIDE_ORDER_NOT_IN_REVIEW = "This cut is not waiting for review.";
export const SLIDES_CHANGED = "The pictures changed. Reload and try again.";

/** Whether `order` holds exactly the names in `current`, each once (any order). */
export function isPermutation(current: readonly string[], order: readonly string[]): boolean {
  if (order.length !== current.length) return false;
  const want = new Set(current);
  return want.size === current.length && new Set(order).size === order.length && order.every((f) => want.has(f));
}

/** Moves the item at `from` to `to` (both clamped into the list); a new array. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (from < 0 || from >= out.length) return out;
  const target = Math.min(Math.max(to, 0), out.length - 1);
  const [item] = out.splice(from, 1);
  out.splice(target, 0, item);
  return out;
}

/** The slides in `order` (already checked as a permutation). */
export const slidesInOrder = (slides: readonly SlideFile[], order: readonly string[]): SlideFile[] =>
  order.map((file) => slides.find((s) => s.file === file) as SlideFile);

/** The file a slide is shown with outside Review and edit and posted as: its copy with the text burned in, else the clean picture. */
export const postedKey = (s: Pick<SlideFile, "key" | "burned">): string => s.burned?.key ?? s.key;

/** Points the cover (preview, final, mediaId) and the list picture at the first slide as it is posted. */
export function coverFromFirst(c: UploadedCut): void {
  const first = c.slides?.[0];
  if (!first) return;
  c.preview = postedKey(first);
  c.final = postedKey(first);
  const mediaId = first.burned ? first.burned.mediaId : first.mediaId;
  if (mediaId) c.mediaId = mediaId;
  else delete c.mediaId;
  if (c.thumb) c.thumb = { key: postedKey(first), mediaId: null };
}

/** Applies a new order to the stored cut: slides, first-slide fields and the list picture. Throws a plain sentence to refuse. */
export function applySlideOrder(c: UploadedCut, order: readonly string[]): void {
  if ((c.kind !== "carousel" && c.kind !== "image") || (c.slides?.length ?? 0) < 2) throw new Error("There is nothing to reorder here.");
  if (c.stage === "scheduled") throw new Error(NO_SLIDE_ORDER_ON_SCHEDULED);
  if (c.stage !== "cut_review" && c.stage !== "final_review") throw new Error(SLIDE_ORDER_NOT_IN_REVIEW);
  const current = c.slides!.map((s) => s.file);
  if (!isPermutation(current, order)) throw new Error(SLIDES_CHANGED);
  c.slides = slidesInOrder(c.slides!, order);
  coverFromFirst(c);
}
