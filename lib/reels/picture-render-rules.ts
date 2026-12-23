/**
 * Pure rules for putting a picture piece's text and zoom on its pictures (lib/reels/picture-render.ts does the database,
 * storage and render service): which slides need burning, when a render in flight counts as failed, and the cut after
 * a render lands or fails. Every burn is made from the clean picture (`slide.key`), so text and zoom never compound; the
 * copy goes on the slide as `slide.burned` with the text and frame it carries, and a slide whose text and frame are
 * unchanged keeps its copy. A slide is burned when it has text, a zoom, or a clean picture that is not the post frame's
 * shape (a whole picture: it is always cut to the frame before it is posted, even centred with no text).
 */
import { RENDER_TIMEOUT_MS } from "./cloud-clips";
import { fillsFrame, hasFrame, isFramed, postFrameOf, sameSlideFrame, type PictureSize, type SlideFrame } from "./slide-frame";
import { sameSlideText, type SlideTextBlock } from "./slide-text";
import { coverFromFirst, postedKey } from "./slide-order";
import { inFirstReview } from "./stores/refusals";
import type { PictureRender, SlideFile, UploadedCut } from "./stores/types";

export const PICTURES_TOO_LONG = "Putting the text on your pictures took too long.";
export const PICTURES_RENDERING = "The text is being put on your pictures. Wait for it to finish, then try again.";
export const PICTURES_ACCEPT_IN = "Your accept is already in. The pictures move to Final review when the text is on them.";
export const PICTURES_TEXT_CHANGED = "The text changed meanwhile. Accept again.";
export const PICTURES_STORY_NEEDS_NEW_SERVICE = "The render service needs its new version before it can make photo Stories. Try again after it is updated.";
/** What a service from before Stories answers to a 1920 tall job (workers/render: the new one also names 1920). */
export const OLD_SERVICE_HEIGHT = /"height" must be a whole number of pixels from 566 to 1350\./;
export const PICTURES_NEED_NEW_SERVICE = "The render service needs its new version before it can put text on pictures. Remove the text to accept now, or try again later.";
export const PICTURES_FRAME_NEEDS_NEW_SERVICE = "The render service needs its new version before it can zoom pictures. Reset the zoom to accept now, or try again later.";
export const PICTURES_FIT_NEEDS_NEW_SERVICE = "The render service needs its new version before it can fit whole pictures to the post, so nothing was posted cropped wrong. Try again after it is updated.";

/** One slide to burn: its text, its frame, and its clean picture's size when that is not the frame's shape (`fit`); at least one. */
export interface BurnItem {
  file: string;
  text?: SlideTextBlock;
  frame?: SlideFrame;
  fit?: PictureSize;
}

/** The picture render in flight that still counts (less than 30 minutes old), or null. */
export function livePictureRender(cut: Pick<UploadedCut, "pictureRender">, now: Date): PictureRender | null {
  const r = cut.pictureRender;
  if (!r) return null;
  const at = Date.parse(r.requestedAt);
  return Number.isFinite(at) && now.getTime() - at < RENDER_TIMEOUT_MS ? r : null;
}

export const pictureRenderTimedOut = (cut: Pick<UploadedCut, "pictureRender">, now: Date): boolean => Boolean(cut.pictureRender) && !livePictureRender(cut, now);

/** What the view says: since when the text is being put on, and why the last try failed. */
export function pictureRenderState(cut: Pick<UploadedCut, "pictureRender" | "lastPictureRender">, now: Date): { rendering: string | null; renderError: string | null } {
  const live = livePictureRender(cut, now);
  if (live) return { rendering: live.requestedAt, renderError: null };
  if (pictureRenderTimedOut(cut, now)) return { rendering: null, renderError: PICTURES_TOO_LONG };
  const last = cut.lastPictureRender;
  return { rendering: null, renderError: last && !last.ok ? last.error ?? "The text could not be put on your pictures." : null };
}

/** The slide's text when it has words, else undefined. */
const wordsOf = (cut: Pick<UploadedCut, "slideText">, file: string): SlideTextBlock | undefined => (cut.slideText?.[file]?.text ? cut.slideText[file] : undefined);
type FrameCut = Pick<UploadedCut, "slides" | "slideFrame" | "postFrame">;
/** The clean picture's size when it is not the post frame's shape (it must be cut to the frame before it is posted), else undefined. */
export const fitOf = (cut: FrameCut, s: Pick<SlideFile, "width" | "height">): PictureSize | undefined =>
  fillsFrame(s, postFrameOf(cut)) ? undefined : { width: s.width, height: s.height };
/** The slide's frame when it is zoomed in, or moved on a picture that is not the frame's shape; else undefined. */
const frameOf = (cut: FrameCut, s: Pick<SlideFile, "file" | "width" | "height">): SlideFrame | undefined => {
  const f = cut.slideFrame?.[s.file];
  return isFramed(f) || (hasFrame(f) && fitOf(cut, s)) ? f : undefined;
};

/** The slides whose text, frame or fit is not in a burned copy yet (new, moved, resized, recoloured, retyped, zoomed, reframed, or a whole picture never cut), in slide order. */
export function slidesToBurn(cut: Pick<UploadedCut, "slides" | "slideText" | "slideFrame" | "postFrame">): BurnItem[] {
  const out: BurnItem[] = [];
  for (const s of cut.slides ?? []) {
    const text = wordsOf(cut, s.file);
    const frame = frameOf(cut, s);
    const fit = fitOf(cut, s);
    if (!text && !frame && !fit) continue;
    if (!s.burned || !sameSlideText(text, s.burned.text) || !sameSlideFrame(frame, s.burned.frame) || burnedIsStale(s)) out.push({ file: s.file, ...(text ? { text } : {}), ...(frame ? { frame } : {}), ...(fit ? { fit } : {}) });
  }
  return out;
}

/** A burned copy made from a clean picture the slide no longer has (the picture was replaced): it must be burned again. */
export const burnedIsStale = (s: Pick<SlideFile, "key" | "burned">): boolean => Boolean(s.burned?.from) && s.burned!.from !== s.key;

/** The same slides with the same text: what Accept read is still what the row holds. */
export const sameBurnPlan = (a: ReadonlyArray<BurnItem>, b: ReadonlyArray<BurnItem>): boolean =>
  a.length === b.length && a.every((x, i) => x.file === b[i].file && sameSlideText(x.text, b[i].text) && sameSlideFrame(x.frame, b[i].frame) && x.fit?.width === b[i].fit?.width && x.fit?.height === b[i].fit?.height);

/** Slides that no longer have text, a frame or a fit, or whose copy was made from an older picture, go back to their clean picture (the cover follows the first slide). */
export function dropUnwantedBurns(cut: UploadedCut): void {
  if (!cut.slides) return;
  const firstBefore = cut.slides[0] ? postedKey(cut.slides[0]) : null;
  cut.slides = cut.slides.map((s) => {
    if (!s.burned || ((wordsOf(cut, s.file) || frameOf(cut, s) || fitOf(cut, s)) && !burnedIsStale(s))) return s;
    const { burned: _gone, ...clean } = s;
    return clean;
  });
  if (cut.slides[0] && postedKey(cut.slides[0]) !== firstBefore) coverFromFirst(cut);
}

/** A picture render older than 30 minutes, cleared and recorded as failed. */
export function clearPictureTimeout(cut: UploadedCut, now: Date): void {
  if (pictureRenderTimedOut(cut, now)) Object.assign(cut, failPictures(cut, PICTURES_TOO_LONG, null, now));
}

/** What Accept clears, whether or not it starts a render. */
export function clearReviewState(c: UploadedCut): void {
  c.changesRequested = false;
  c.note = "";
  delete c.clipNotes;
}

/**
 * Pure: the cut after the render in flight landed. Each burned slide gets its copy (`outputs` by file: size and the
 * media row that counts it) and the text it carries; the cover follows the first slide; the cut moves to Final review
 * unless it was sent back meanwhile.
 */
export function landPictures(input: UploadedCut, outputs: Map<string, { sizeBytes: number; mediaId: string | null }>, computeSeconds: number | null, now: Date): UploadedCut {
  const cut: UploadedCut = structuredClone(input);
  const render = cut.pictureRender;
  if (!render || !cut.slides) throw new Error("no picture render in flight");
  cut.slides = cut.slides.map((s) => {
    const done = render.slides.find((r) => r.file === s.file);
    const out = done ? outputs.get(s.file) : undefined;
    return done && out ? { ...s, burned: { key: done.key, sizeBytes: out.sizeBytes, mediaId: out.mediaId, ...(done.text ? { text: done.text } : {}), ...(done.frame ? { frame: done.frame } : {}), from: s.key } } : s;
  });
  coverFromFirst(cut);
  cut.pictureRender = null;
  cut.lastPictureRender = { at: now.toISOString(), jobId: render.jobId, ok: true, computeSeconds };
  if (inFirstReview(cut.stage) && !cut.changesRequested) cut.stage = "final_review";
  return cut;
}

/** Pure: the cut after the render in flight failed: the pictures stay as they were, the error is kept for the view. */
export function failPictures(input: UploadedCut, error: string, computeSeconds: number | null, now: Date): UploadedCut {
  const cut: UploadedCut = structuredClone(input);
  const render = cut.pictureRender;
  if (!render) return cut;
  cut.pictureRender = null;
  cut.lastPictureRender = { at: now.toISOString(), jobId: render.jobId, ok: false, computeSeconds, error: error.slice(0, 300) };
  return cut;
}
