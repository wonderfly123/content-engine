/**
 * How a carousel or single picture post's slide is framed: which part of its clean picture shows in the post's frame
 * (1080 wide, 566 to 1350 tall on the grid, 1920 for a photo Story). Stored on the cut keyed by the slide's file name (`cut.slideFrame`, like `slideText`, so
 * it follows the picture through a reorder); Accept burns it into the slide's copy together with its text
 * (lib/reels/picture-render.ts).
 *
 * A clean picture either fills the frame exactly (its shape is the frame's: every slide uploaded before whole pictures
 * were kept) or is larger on one side (the whole picture, scaled to cover the frame). Zoom 1 is "cover": the picture just
 * fills the frame. A picture that fills the frame has nothing to move at zoom 1, so a frame at zoom 1 is no frame and is
 * never stored. A picture with room on one side can be moved at zoom 1, so `{ zoom: 1, x, y }` is stored when it is not
 * centred, and such a slide is always cropped before it is posted (even centred, with no text).
 *
 * `slideCrop` (through `cropRect`) is the one place the crop is worked out: the preview (CSS from `frameCss` and
 * `adjustBoxes`) and the render service's ffmpeg crop (workers/render/src/pictures.ts keeps a copy of `cropRect`; both
 * tests pin the same numbers) come from it, so what the reviewer sees is what gets posted. Pure: the browser imports this too.
 */
import { pictureFrameHeight, PICTURE_FRAME_HEIGHT, PICTURE_FRAME_WIDTH } from "./slide-text";

/** `zoom` 1 to 3; `x`, `y` (0 to 1) are the point of the clean picture at the centre of what shows. */
export interface SlideFrame {
  zoom: number;
  x: number;
  y: number;
}

/** A size in pixels: a clean picture's own, or the post's frame. */
export interface PictureSize {
  width: number;
  height: number;
}

export const SLIDE_ZOOM_MIN = 1;
export const SLIDE_ZOOM_MAX = 3;
export const SLIDE_ZOOM_STEP = 0.1;
/** The longest side a kept whole picture may have (a panorama is cut down to this from the centre). */
export const PICTURE_MAX_SIDE = 4096;
/** A picture within 2% of the frame's shape fills it (rounding, and Instagram's own 1% slack on old uploads). */
const SAME_SHAPE = 0.02;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const grid = (n: number): number => Math.round(n * 10000) / 10000;

/** Zoom as the slider has it: a multiple of 0.1 from 1 to 3. */
export const clampZoom = (zoom: number): number => clamp(Math.round(zoom / SLIDE_ZOOM_STEP) / (1 / SLIDE_ZOOM_STEP), SLIDE_ZOOM_MIN, SLIDE_ZOOM_MAX);

/** The post frame the render frames slides of this size in: 1080 wide and as tall as their shape (lib/reels/slide-text.ts pictureFrameHeight). */
export function frameBox(slide: PictureSize | null | undefined): PictureSize {
  return { width: PICTURE_FRAME_WIDTH, height: pictureFrameHeight(slide) };
}

/** A Story's frame: 9:16. Only a picture uploaded with shape "story" has it; a frame is never worked out to be this tall. */
export const STORY_FRAME = { width: PICTURE_FRAME_WIDTH, height: 1920 } as const;
export const isStoryFrame = (size: PictureSize | null | undefined): boolean => size?.width === STORY_FRAME.width && size.height === STORY_FRAME.height;

/**
 * Whether this piece is a photo Story: a single picture whose post frame is a Story's (the stored `postFrame`, or the
 * view's `slideSize`). The one test everything uses; it goes only to Story, and a grid-shaped picture only to the grid.
 */
export const isPictureStory = (cut: { kind?: string; postFrame?: PictureSize | null; slideSize?: PictureSize | null }): boolean =>
  cut.kind === "image" && isStoryFrame(cut.postFrame ?? cut.slideSize);

export const STORY_ONE_PICTURE = "A photo Story is one picture. Send each photo as its own Story.";
export const STORY_ONLY = "A photo Story can only go to Story.";
export const GRID_PICTURE_NOT_STORY = "This picture is shaped for the grid, so it cannot be a Story. To post it as a Story, upload it again with shape story.";

/** The post shapes an upload may ask for. */
export const POST_SHAPES = {
  portrait: { width: PICTURE_FRAME_WIDTH, height: PICTURE_FRAME_HEIGHT },
  square: { width: PICTURE_FRAME_WIDTH, height: PICTURE_FRAME_WIDTH },
  landscape: { width: PICTURE_FRAME_WIDTH, height: 566 },
  story: STORY_FRAME,
} as const;
export type PostShape = keyof typeof POST_SHAPES;

/** The post's frame: the one stored on the cut, else worked out from its first slide as it always was (4:5 when unknown). */
export function postFrameOf(cut: { postFrame?: PictureSize | null; slides?: ReadonlyArray<PictureSize> | null }): PictureSize {
  // Only a stored Story frame is 9:16: a frame worked out from a slide stays capped at 4:5, so an old tall picture is no Story.
  if (isStoryFrame(cut.postFrame)) return { ...STORY_FRAME };
  return cut.postFrame ? frameBox(cut.postFrame) : frameBox(cut.slides?.[0]);
}

/** Whether a picture has the frame's shape, so it fills it exactly (and is framed exactly as before). Unknown sizes count as filling. */
export function fillsFrame(picture: PictureSize | null | undefined, frame: PictureSize): boolean {
  if (!picture || !(picture.width > 0) || !(picture.height > 0)) return true;
  return Math.abs((frame.width * picture.height) / picture.width - frame.height) <= frame.height * SAME_SHAPE;
}

/** Whether a clean picture covers the post's frame (at least as wide and as tall) and is not over the longest side allowed. */
export const coversFrame = (picture: PictureSize, frame: PictureSize): boolean =>
  picture.width >= frame.width && picture.height >= frame.height && Math.max(picture.width, picture.height) <= PICTURE_MAX_SIDE;

/** The largest rectangle of `shape`'s proportions inside a `width` x `height` picture (the whole picture without a shape). */
function coverBase(width: number, height: number, shape?: PictureSize): { w: number; h: number } {
  if (!shape || !(shape.width > 0) || !(shape.height > 0)) return { w: width, h: height };
  const ratio = shape.width / shape.height;
  const w = Math.min(width, height * ratio);
  const h = Math.min(height, width / ratio);
  // Within a pixel of the picture's side is the whole side (no room to move there).
  return { w: width - w < 1 ? width : w, h: height - h < 1 ? height : h };
}

/** How much of the picture's width and height the frame shows at zoom 1 (1 on a side with no room to move). */
function coverShare(picture: PictureSize | null | undefined, frame: PictureSize | null | undefined): { x: number; y: number } {
  if (!picture || !frame || fillsFrame(picture, frame)) return { x: 1, y: 1 };
  const base = coverBase(picture.width, picture.height, frame);
  return { x: base.w / picture.width, y: base.h / picture.height };
}

/** The centre range on one side at this zoom: the crop never leaves the picture, so the picture always fills the slide. */
function centreRange(zoom: number, share = 1): { lo: number; hi: number } {
  return { lo: Math.ceil(((0.5 * share) / zoom) * 10000) / 10000, hi: Math.floor((1 - (0.5 * share) / zoom) * 10000) / 10000 };
}

/**
 * A frame from untrusted input for a clean picture of size `picture` in the post's `frame`: numbers clamped (zoom to the
 * slider's steps, the centre to where the picture still fills the frame). Null when there is nothing to store: zoom 1 on a
 * picture that fills the frame, or zoom 1 centred. Without a picture size it is a picture that fills the frame.
 * Throws a plain sentence for a non-number.
 */
export function parseSlideFrame(input: { zoom: number; x: number; y: number }, picture?: PictureSize | null, frame?: PictureSize | null): SlideFrame | null {
  if (![input.zoom, input.x, input.y].every((n) => typeof n === "number" && Number.isFinite(n))) throw new Error("Pick a zoom from 1 to 3.");
  const zoom = clampZoom(input.zoom);
  const share = coverShare(picture, frame);
  if (zoom <= SLIDE_ZOOM_MIN && share.x === 1 && share.y === 1) return null;
  const rx = centreRange(zoom, share.x);
  const ry = centreRange(zoom, share.y);
  const out = { zoom, x: grid(clamp(input.x, rx.lo, rx.hi)), y: grid(clamp(input.y, ry.lo, ry.hi)) };
  return hasFrame(out) ? out : null;
}

/** Zoomed in. */
export const isFramed = (f: SlideFrame | null | undefined): f is SlideFrame => Boolean(f) && f!.zoom > SLIDE_ZOOM_MIN;

/** A frame worth storing: zoomed in, or moved off the centre (only a picture with room to move keeps one at zoom 1). */
export const hasFrame = (f: SlideFrame | null | undefined): f is SlideFrame => Boolean(f) && (f!.zoom > SLIDE_ZOOM_MIN || f!.x !== 0.5 || f!.y !== 0.5);

/** Exactly the same zoom and place (no frame and zoom 1 centred are the same). */
export const sameSlideFrame = (a: SlideFrame | null | undefined, b: SlideFrame | null | undefined): boolean =>
  (!hasFrame(a) && !hasFrame(b)) || (hasFrame(a) && hasFrame(b) && a.zoom === b.zoom && a.x === b.x && a.y === b.y);

/** The point of the picture at the centre of what shows, from where the framing dialog put the picture (CSS object-position: 0 to 1 of its overflow). */
export function frameFromFocus(focus: { x: number; y: number }, picture: PictureSize, frame: PictureSize): { zoom: number; x: number; y: number } {
  const share = coverShare(picture, frame);
  const along = (f: number, s: number) => clamp(f, 0, 1) * (1 - s) + s / 2;
  return { zoom: SLIDE_ZOOM_MIN, x: along(focus.x, share.x), y: along(focus.y, share.y) };
}

/** Takes a slide's frame out of the cut's record (a picture replaced or a slide removed): the frame was for the old picture. */
export function dropFrame(cut: { slideFrame?: Record<string, SlideFrame> }, file: string): void {
  if (!cut.slideFrame?.[file]) return;
  const { [file]: _gone, ...rest } = cut.slideFrame;
  if (Object.keys(rest).length) cut.slideFrame = rest;
  else delete cut.slideFrame;
}

/** A crop in pixels of the picture: its left and top edge and its size, all whole even numbers. */
export interface CropRect {
  left: number;
  top: number;
  w: number;
  h: number;
}

const evenDown = (n: number): number => n - (n % 2);
const evenNear = (n: number): number => Math.round(n / 2) * 2;

/**
 * The part of a `width` x `height` picture a frame shows. Without `shape`, the picture is the frame's own shape: w = width
 * / zoom, h = height / zoom. With `shape` (the post frame's), the largest rectangle of that shape inside the picture is
 * divided by the zoom. Centred on (x, y) (the centre when there is no frame), kept inside the picture and rounded to
 * whole even pixels (ffmpeg's crop on yuv420 wants even numbers). The whole picture when there is nothing to crop.
 * workers/render/src/pictures.ts cropRect is the same arithmetic.
 */
export function cropRect(frame: SlideFrame | null | undefined, width: number, height: number, shape?: PictureSize): CropRect {
  const zoom = frame && frame.zoom > SLIDE_ZOOM_MIN ? frame.zoom : SLIDE_ZOOM_MIN;
  const base = coverBase(width, height, shape);
  if (zoom === SLIDE_ZOOM_MIN && base.w === width && base.h === height) return { left: 0, top: 0, w: width, h: height };
  const x = frame?.x ?? 0.5;
  const y = frame?.y ?? 0.5;
  const w = clamp(evenNear(base.w / zoom), 2, evenDown(width));
  const h = clamp(evenNear(base.h / zoom), 2, evenDown(height));
  const left = clamp(evenNear(x * width - w / 2), 0, evenDown(width - w));
  const top = clamp(evenNear(y * height - h / 2), 0, evenDown(height - h));
  return { left, top, w, h };
}

/**
 * The crop a slide gets and the pixels it is measured in. A picture that fills the frame is measured in the frame's own
 * pixels, exactly as before (the render first scales it to the frame); any other picture in its own pixels, cut to the
 * frame's shape. `picture` is the clean picture's size; `frame` the post's (frameBox of the picture when not given).
 */
export function slideCrop(f: SlideFrame | null | undefined, picture: PictureSize | null | undefined, frame: PictureSize = frameBox(picture)): { space: PictureSize; rect: CropRect } {
  if (fillsFrame(picture, frame)) return { space: { width: frame.width, height: frame.height }, rect: cropRect(f, frame.width, frame.height) };
  return { space: { width: picture!.width, height: picture!.height }, rect: cropRect(f, picture!.width, picture!.height, frame) };
}

/** Whether a slide shows less than its whole clean picture: it is zoomed in, or the picture is not the frame's shape. */
export const isCropped = (f: SlideFrame | null | undefined, picture: PictureSize | null | undefined, frame: PictureSize = frameBox(picture)): boolean =>
  isFramed(f) || !fillsFrame(picture, frame);

/**
 * The CSS that shows only the crop of a picture drawn inside a box of the frame's shape (position the image absolute and
 * let the box clip it): the whole picture is made `100 * width / w` percent of the box wide and moved left by the crop's left edge.
 */
export function frameCss(f: SlideFrame | null | undefined, picture: PictureSize | null | undefined, frame: PictureSize = frameBox(picture)): { width: string; height: string; left: string; top: string } {
  const { space, rect: r } = slideCrop(f, picture, frame);
  return { width: `${(100 * space.width) / r.w}%`, height: `${(100 * space.height) / r.h}%`, left: `${(-100 * r.left) / r.w}%`, top: `${(-100 * r.top) / r.h}%` };
}

/** A box in percent of the slide's frame on screen. */
export interface PercentBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * For adjusting a slide: the whole clean picture contained in the frame's box (`picture`) and the window of what shows
 * on it (`window`), both in percent of the box. The box keeps its size; a picture that fills the frame fills the box.
 */
export function adjustBoxes(f: SlideFrame | null | undefined, picture: PictureSize | null | undefined, frame: PictureSize = frameBox(picture)): { picture: PercentBox; window: PercentBox } {
  const { space, rect } = slideCrop(f, picture, frame);
  const boxRatio = frame.width / frame.height;
  const ratio = space.width / space.height;
  const pw = ratio >= boxRatio ? 100 : (100 * ratio) / boxRatio;
  const ph = ratio >= boxRatio ? (100 * boxRatio) / ratio : 100;
  const pic = { left: (100 - pw) / 2, top: (100 - ph) / 2, width: pw, height: ph };
  return {
    picture: pic,
    window: {
      left: pic.left + (pw * rect.left) / space.width,
      top: pic.top + (ph * rect.top) / space.height,
      width: (pw * rect.w) / space.width,
      height: (ph * rect.h) / space.height,
    },
  };
}

/** How much of the picture's width and height one box of the frame shows (what a drag of one box width moves the centre by). */
export function shownShare(f: SlideFrame | null | undefined, picture: PictureSize | null | undefined, frame: PictureSize = frameBox(picture)): { x: number; y: number } {
  const { space, rect } = slideCrop(f, picture, frame);
  return { x: rect.w / space.width, y: rect.h / space.height };
}

/** Whether the frame can be moved at all on this picture at this zoom (zoomed in, or a picture with room on a side). */
export const canMove = (f: SlideFrame | null | undefined, picture: PictureSize | null | undefined, frame: PictureSize = frameBox(picture)): boolean => {
  const s = shownShare(f, picture, frame);
  return s.x < 0.999 || s.y < 0.999;
};
