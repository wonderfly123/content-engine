/**
 * How a carousel or single picture post's slide is framed: zoomed in on its clean picture and moved so the part the
 * reviewer wants shows. Stored on the cut keyed by the slide's file name (`cut.slideFrame`, like `slideText`, so it
 * follows the picture through a reorder). The clean slide is already cropped to the post's shape and the original is not
 * kept, so framing only zooms IN (1x to 3x) and moves the crop; Accept burns it into the slide's copy together with its
 * text (lib/reels/picture-render.ts). At zoom 1 there is no frame: it is dropped, never stored.
 *
 * `cropRect` is the one place the crop is worked out: the preview (CSS from `frameCss`) and the render service's ffmpeg
 * crop (workers/render/src/pictures.ts keeps a copy of the same arithmetic; both tests pin the same numbers) come from it,
 * so what the reviewer sees is what gets posted. Pure: the browser imports this too.
 */
import { pictureFrameHeight, PICTURE_FRAME_WIDTH } from "./slide-text";

/** `zoom` 1 to 3; `x`, `y` (0 to 1) are the point of the clean picture at the centre of what shows. */
export interface SlideFrame {
  zoom: number;
  x: number;
  y: number;
}

export const SLIDE_ZOOM_MIN = 1;
export const SLIDE_ZOOM_MAX = 3;
export const SLIDE_ZOOM_STEP = 0.1;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const grid = (n: number): number => Math.round(n * 10000) / 10000;

/** Zoom as the slider has it: a multiple of 0.1 from 1 to 3. */
export const clampZoom = (zoom: number): number => clamp(Math.round(zoom / SLIDE_ZOOM_STEP) / (1 / SLIDE_ZOOM_STEP), SLIDE_ZOOM_MIN, SLIDE_ZOOM_MAX);

/** The centre range at this zoom: the crop never leaves the picture, so the picture always fills the slide. */
function centreRange(zoom: number): { lo: number; hi: number } {
  return { lo: Math.ceil((0.5 / zoom) * 10000) / 10000, hi: Math.floor((1 - 0.5 / zoom) * 10000) / 10000 };
}

/** A frame from untrusted input: numbers clamped (zoom to the slider's steps, the centre to where the picture still fills the slide). Null at zoom 1 (not framed). Throws a plain sentence for a non-number. */
export function parseSlideFrame(input: { zoom: number; x: number; y: number }): SlideFrame | null {
  if (![input.zoom, input.x, input.y].every((n) => typeof n === "number" && Number.isFinite(n))) throw new Error("Pick a zoom from 1 to 3.");
  const zoom = clampZoom(input.zoom);
  if (zoom <= SLIDE_ZOOM_MIN) return null;
  const { lo, hi } = centreRange(zoom);
  return { zoom, x: grid(clamp(input.x, lo, hi)), y: grid(clamp(input.y, lo, hi)) };
}

/** Zoomed in: only then is there a frame to store, show or burn. */
export const isFramed = (f: SlideFrame | null | undefined): f is SlideFrame => Boolean(f) && f!.zoom > SLIDE_ZOOM_MIN;

/** Exactly the same zoom and place (no frame and zoom 1 are the same). */
export const sameSlideFrame = (a: SlideFrame | null | undefined, b: SlideFrame | null | undefined): boolean =>
  (!isFramed(a) && !isFramed(b)) || (isFramed(a) && isFramed(b) && a.zoom === b.zoom && a.x === b.x && a.y === b.y);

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
 * The part of a `width` x `height` picture a frame shows: w = width / zoom, h = height / zoom, centred on (x, y) and kept
 * inside the picture, rounded to whole even pixels (ffmpeg's crop on yuv420 wants even numbers). The whole picture when not framed.
 */
export function cropRect(frame: SlideFrame | null | undefined, width: number, height: number): CropRect {
  if (!isFramed(frame)) return { left: 0, top: 0, w: width, h: height };
  const w = clamp(evenNear(width / frame.zoom), 2, evenDown(width));
  const h = clamp(evenNear(height / frame.zoom), 2, evenDown(height));
  const left = clamp(evenNear(frame.x * width - w / 2), 0, evenDown(width - w));
  const top = clamp(evenNear(frame.y * height - h / 2), 0, evenDown(height - h));
  return { left, top, w, h };
}

/** The picture the render frames the slide in: 1080 wide and as tall as the slides are (lib/reels/slide-text.ts pictureFrameHeight). */
export function frameBox(slide: { width: number; height: number } | null | undefined): { width: number; height: number } {
  return { width: PICTURE_FRAME_WIDTH, height: pictureFrameHeight(slide) };
}

/**
 * The CSS that shows only the crop of a picture drawn inside a box of the slide's shape (position the image absolute and
 * let the box clip it): the whole picture is made `100 * width / w` percent of the box wide and moved left by the crop's left edge.
 */
export function frameCss(frame: SlideFrame, slide: { width: number; height: number } | null | undefined): { width: string; height: string; left: string; top: string } {
  const box = frameBox(slide);
  const r = cropRect(frame, box.width, box.height);
  return { width: `${(100 * box.width) / r.w}%`, height: `${(100 * box.height) / r.h}%`, left: `${(-100 * r.left) / r.w}%`, top: `${(-100 * r.top) / r.h}%` };
}
