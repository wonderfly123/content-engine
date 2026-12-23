/**
 * Pure rules for changing which pictures are in a carousel or single picture post on Review and edit (the database,
 * storage and render service are in ./slide-pictures-server.ts):
 *
 *   add      a picture from the reviewer's computer or the brand's library becomes a new slide, at the end or where it
 *            was dropped. It is made into a clean slide by the render service first (`slidePrepares`), under a free
 *            slide name that stays reserved meanwhile. The clean slide is the whole picture, scaled to cover the post's
 *            frame; where the reviewer put it in the framing dialog becomes its first frame (zoom 1), so it can be moved later.
 *            A render service from before whole pictures crops it to the frame instead: that slide lands with no frame.
 *   replace  the same, but the new slide takes slide `file`'s place and keeps its name, so it keeps its text block
 *            (`slideText` is keyed by name); its zoom is dropped with the old picture. Its burned copy is dropped: Accept burns the text again.
 *   remove   at once. Its text goes with it; at least one picture stays.
 *
 * The kind follows the count (one picture is a single picture post, two or more a carousel), the cover follows the
 * first slide (./slide-order.ts coverFromFirst). Only in Review and edit, and not while the text is being put on the
 * pictures. A picture still being made after 30 minutes counts as failed. Old files are left on R2 and keep counting
 * against storage, as a replaced version's files do.
 */
import { RENDER_TIMEOUT_MS } from "./cloud-clips";
import { livePictureRender, PICTURES_RENDERING } from "./picture-render-rules";
import { coversFrame, dropFrame, frameFromFocus, isStoryFrame, parseSlideFrame, postFrameOf, STORY_ONE_PICTURE } from "./slide-frame";
import { coverFromFirst, postedKey } from "./slide-order";
import { inFirstReview } from "./stores/refusals";
import { MAX_SLIDES, isPictureKind, kindForSlides, slideFile, type PreparingSlideView, type SlideFile, type SlidePrepare, type UploadedCut } from "./stores/types";

/** Largest picture the reviewer may send (a HEIC or a big JPEG straight off a camera). */
export const MAX_PICTURE_UPLOAD_BYTES = 50 * 1024 * 1024;
/** How long the browser's upload link works. */
export const PICTURE_UPLOAD_LINK_SECONDS = 60 * 60;
/** Uploads remembered on the row (a drop of ten pictures plus room); older ones are forgotten. */
export const UPLOADS_KEPT = 20;
/** A clean slide is about 1 MB; this much room is wanted before one is made. */
export const SLIDE_ROOM_BYTES = 8 * 1024 * 1024;

export const PICTURES_NOT_IN_REVIEW = "Pictures can only be added, removed or replaced in Review and edit.";
export const PICTURES_FULL = `A carousel has at most ${MAX_SLIDES} pictures.`;
export const KEEP_ONE = "A post needs at least one picture.";
export const SLIDE_GONE = "That picture is not in this post any more. Reload and try again.";
export const SLIDE_BUSY = "A new picture is already on its way for that slide. Wait for it to finish.";
export const PICTURES_ADDING = "New pictures are still being added. Wait for them to finish, then accept.";
export const PREPARE_TOO_LONG = "Adding the picture took too long. Try again.";
export const PREPARE_NEEDS_NEW_SERVICE = "The render service needs its new version before it can add pictures. Try again after it is updated.";
export const UPLOAD_MISSING = "Your picture did not arrive. Try adding it again.";
export const NOT_A_PICTURE_TYPE = "Add a JPEG, PNG, HEIC or WebP picture.";
export const UPLOAD_TOO_BIG = "That picture is over 50 MB. Export it smaller.";
export const PICTURES_NO_ROOM = "This organization is out of storage, so the picture cannot be added. Archive or delete files, then try again.";
export const REPLACED_SLIDE_GONE = "The slide it was replacing was removed, so the new picture was not used.";

/** The new pictures still being made (less than 30 minutes old). */
export function livePrepares(cut: Pick<UploadedCut, "slidePrepares">, now: Date): SlidePrepare[] {
  return (cut.slidePrepares ?? []).filter((p) => {
    const at = Date.parse(p.requestedAt);
    return Number.isFinite(at) && now.getTime() - at < RENDER_TIMEOUT_MS;
  });
}

/** Drops new pictures older than 30 minutes, recording the last as failed. */
export function clearStalePrepares(cut: UploadedCut, now: Date): void {
  const all = cut.slidePrepares ?? [];
  const live = livePrepares(cut, now);
  if (live.length === all.length) return;
  const stale = all.filter((p) => !live.includes(p));
  cut.lastSlidePrepare = { at: now.toISOString(), jobId: stale[stale.length - 1].jobId, ok: false, error: PREPARE_TOO_LONG };
  setPrepares(cut, live);
}

function setPrepares(cut: UploadedCut, list: SlidePrepare[]): void {
  if (list.length) cut.slidePrepares = list;
  else delete cut.slidePrepares;
}

/** Throws a plain sentence when the pictures of this cut cannot be changed now. */
export function refusePictureChange(cut: UploadedCut, now: Date): void {
  if (!isPictureKind(cut.kind) || !cut.slides?.length) throw new Error("Only a carousel or picture post has pictures to change.");
  if (!inFirstReview(cut.stage)) throw new Error(PICTURES_NOT_IN_REVIEW);
  if (livePictureRender(cut, now)) throw new Error(PICTURES_RENDERING);
}

/** Where a new picture goes: the lowest free slide name (none taken by a slide or a picture on its way) and its place. */
export function planAdd(cut: UploadedCut, at: number | undefined, now: Date): { file: string; at: number } {
  const slides = cut.slides ?? [];
  if (isStoryFrame(postFrameOf(cut))) throw new Error(STORY_ONE_PICTURE);
  const adding = livePrepares(cut, now).filter((p) => p.action === "add");
  if (slides.length + adding.length >= MAX_SLIDES) throw new Error(PICTURES_FULL);
  const taken = new Set([...slides.map((s) => s.file), ...adding.map((p) => p.file)]);
  const file = Array.from({ length: MAX_SLIDES }, (_, i) => slideFile(i)).find((f) => !taken.has(f));
  if (!file) throw new Error(PICTURES_FULL);
  const place = at === undefined || !Number.isInteger(at) ? slides.length : Math.min(Math.max(at, 0), slides.length);
  return { file, at: place };
}

/** Checks a replacement can start: the slide is there and no other new picture is on its way for it. */
export function planReplace(cut: UploadedCut, file: string, now: Date): { file: string; at: number } {
  const at = (cut.slides ?? []).findIndex((s) => s.file === file);
  if (at < 0) throw new Error(SLIDE_GONE);
  if (livePrepares(cut, now).some((p) => p.action === "replace" && p.file === file)) throw new Error(SLIDE_BUSY);
  return { file, at };
}

/** Records a new picture on its way (after the plan was checked on this same cut). */
export function addPrepare(cut: UploadedCut, item: SlidePrepare, now: Date): void {
  setPrepares(cut, [...livePrepares(cut, now), item]);
  delete cut.lastSlidePrepare;
}

/** Takes a new picture back off the list (its job was never sent). */
export function dropPrepare(cut: UploadedCut, jobId: string): void {
  setPrepares(cut, (cut.slidePrepares ?? []).filter((p) => p.jobId !== jobId));
}

/** Points the cover at the first slide when the first slide's picture changed. */
function followFirst(cut: UploadedCut, before: string | null): void {
  const first = cut.slides?.[0];
  if (first && `${first.file}|${postedKey(first)}` !== before) coverFromFirst(cut);
}
const firstOf = (cut: UploadedCut): string | null => (cut.slides?.[0] ? `${cut.slides[0].file}|${postedKey(cut.slides[0])}` : null);

/** Removes slide `file` (and its text and zoom) from the stored cut. Throws a plain sentence to refuse. */
export function applyRemoveSlide(cut: UploadedCut, file: string, now: Date): void {
  refusePictureChange(cut, now);
  const slides = cut.slides!;
  if (!slides.some((s) => s.file === file)) throw new Error(SLIDE_GONE);
  if (slides.length <= 1) throw new Error(KEEP_ONE);
  if (livePrepares(cut, now).some((p) => p.action === "replace" && p.file === file)) throw new Error(SLIDE_BUSY);
  const before = firstOf(cut);
  cut.slides = slides.filter((s) => s.file !== file);
  if (cut.slideText?.[file]) {
    const { [file]: _gone, ...rest } = cut.slideText;
    if (Object.keys(rest).length) cut.slideText = rest;
    else delete cut.slideText;
  }
  dropFrame(cut, file);
  cut.kind = kindForSlides(cut.slides.length);
  followFirst(cut, before);
}

/** A clean slide as made, before it has a name: where it is, its size, the media row that counts it, its pixels. */
export type MadeSlide = Omit<SlideFile, "file" | "burned">;

/**
 * Pure: the cut after new picture `jobId` was made. An add goes in at its place (or the end); a replacement takes its
 * slide's place and name (its text stays, its burned copy goes). The kind and cover follow. `landed` is false (and the
 * reason recorded for the view) when it can no longer be used: the slide it replaced is gone, the carousel is full, or
 * it does not cover the post's frame. The post's frame is pinned on the cut first (a new picture of another shape must
 * not change it). A picture larger than the frame gets the framing dialog's focus as its first frame.
 */
export function landPrepare(input: UploadedCut, jobId: string, made: MadeSlide, now: Date): { cut: UploadedCut; landed: boolean } {
  const cut: UploadedCut = structuredClone(input);
  const item = cut.slidePrepares?.find((p) => p.jobId === jobId);
  if (!item) return { cut, landed: false };
  setPrepares(cut, cut.slidePrepares!.filter((p) => p.jobId !== jobId));
  const fail = (error: string) => {
    cut.lastSlidePrepare = { at: now.toISOString(), jobId, ok: false, error };
    return { cut, landed: false };
  };
  const slides = cut.slides ?? [];
  const frame = postFrameOf(cut);
  if (!coversFrame(made, frame)) return fail("The new picture did not come out big enough for the post.");
  const before = firstOf(cut);
  const slide: SlideFile = { file: item.file, ...made };
  if (item.action === "replace") {
    const at = slides.findIndex((s) => s.file === item.file);
    if (at < 0) return fail(REPLACED_SLIDE_GONE);
    cut.slides = slides.map((s, i) => (i === at ? slide : s));
    // The zoom was for the old picture; the text stays.
    dropFrame(cut, item.file);
  } else {
    if (slides.length >= MAX_SLIDES) return fail(PICTURES_FULL);
    if (slides.some((s) => s.file === item.file)) return fail("The new picture could not be added. Try again.");
    const next = [...slides];
    next.splice(Math.min(Math.max(item.at, 0), slides.length), 0, slide);
    cut.slides = next;
  }
  cut.postFrame = frame;
  // Exactly the frame's size: nothing to move (or an older service cropped it around the focus already).
  const first = item.focus && (made.width !== frame.width || made.height !== frame.height) ? parseSlideFrame(frameFromFocus(item.focus, made, frame), made, frame) : null;
  if (first) cut.slideFrame = { ...(cut.slideFrame ?? {}), [item.file]: first };
  cut.kind = kindForSlides(cut.slides.length);
  followFirst(cut, before);
  cut.lastSlidePrepare = { at: now.toISOString(), jobId, ok: true };
  return { cut, landed: true };
}

/** Pure: the cut after new picture `jobId` could not be made: nothing else changes, the sentence is kept for the view. */
export function failPrepare(input: UploadedCut, jobId: string, error: string, now: Date): UploadedCut {
  const cut: UploadedCut = structuredClone(input);
  if (!cut.slidePrepares?.some((p) => p.jobId === jobId)) return cut;
  setPrepares(cut, cut.slidePrepares.filter((p) => p.jobId !== jobId));
  cut.lastSlidePrepare = { at: now.toISOString(), jobId, ok: false, error: error.slice(0, 300) };
  return cut;
}

/** What the view says: the new pictures on their way (no keys) and why the last one failed. */
export function preparingView(cut: Pick<UploadedCut, "slidePrepares" | "lastSlidePrepare">, now: Date): { preparing: PreparingSlideView[]; prepareError: string | null } {
  const live = livePrepares(cut, now);
  const stale = (cut.slidePrepares ?? []).length > live.length;
  const last = cut.lastSlidePrepare;
  return {
    preparing: live.map((p) => ({ id: p.jobId, action: p.action, file: p.file, at: p.at, since: p.requestedAt })),
    prepareError: stale ? PREPARE_TOO_LONG : last && !last.ok ? last.error ?? "The picture could not be added." : null,
  };
}

/** A short stamp of a slide's picture that changes when the picture does (FNV-1a of the clean key and the posted key). */
export function slideStamp(s: Pick<SlideFile, "key" | "burned">): string {
  let h = 2166136261;
  for (const ch of `${s.key}|${postedKey(s)}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h.toString(36);
}
