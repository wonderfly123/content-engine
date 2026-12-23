/**
 * The `pictures` job: zoom and text burned into copies of a carousel's clean slides. Each slide is read from its presigned
 * link and framed to 1080 x `height` (1350 for 4:5, 1920 for a photo Story; the app sends the post's own shape), its one block of text drawn
 * exactly as the video's opening text is (src/text.ts: same wrap table, sizes in percent of the 1080 width, centre at
 * x%, y% of the picture), and written as a JPEG at quality 2 with no metadata, then PUT to its own presigned link.
 * Framing: a slide without `picture` is a clean picture of the frame's shape, scaled and cropped to fill 1080 x `height`
 * from the centre, then zoomed in by its `crop` when it has one (the rectangle `cropRect` gives, scaled back). A slide
 * with `picture` (the clean picture's pixel size) is a whole picture of another shape: it is cut straight from the whole
 * picture to the rectangle `cropRect` gives for its `crop` and the frame's shape, then scaled to 1080 x `height`.
 * A slide has `text`, `crop` or both (`picture` comes with a `crop`). `cropRect` is the same arithmetic as
 * lib/reels/slide-frame.ts (the worker cannot import app code); both tests pin the same numbers, so the preview and the
 * picture agree.
 * Pure: no Cloudflare or Node imports (vitest runs it as is, the container with Node's type stripping). Text reaches
 * ffmpeg only through `textfile=` (src/text.ts drawtextFilters), never inside a filter string.
 */
import { finite, isRecord, validUrl, type ValidateOptions } from "./links.ts";
import { NET_ARGS } from "./plan.ts";
import { drawtextFilters, TEXT_DEFAULT_COLOR, TEXT_DEFAULT_SIZE_PCT, TEXT_DEFAULT_WIDTH_PCT, TEXT_FRAME_WIDTH, TEXT_MAX_SIZE_PCT, TEXT_MAX_WIDTH_PCT, TEXT_MIN_SIZE_PCT, TEXT_MIN_WIDTH_PCT, type ShotText } from "./text.ts";

/** Instagram takes at most 10 pictures in one carousel. */
export const MAX_PICTURES = 10;
/** Every picture is 1080 wide; its height is from 566 (1.91:1) to 1350 (4:5) on the grid, or exactly 1920 (a 9:16 Story). */
export const PICTURE_WIDTH = TEXT_FRAME_WIDTH;
export const PICTURE_MIN_HEIGHT = 566;
export const PICTURE_MAX_HEIGHT = 1350;
export const PICTURE_STORY_HEIGHT = 1920;
export const PICTURE_TEXT_MAX_CHARS = 120;
export const PICTURE_MAX_ZOOM = 3;
/** The largest clean picture side a `picture` may declare. */
export const PICTURE_MAX_SOURCE_SIDE = 8192;

/** One slide's text: as the opening text, without a time (a picture has none). */
export interface PictureText {
  /** 1 to 120 characters after trimming; "\n" is a hard line break, no other control character. */
  value: string;
  /** Centre as a percentage of the picture's width (10 to 90) and height (5 to 95). */
  x: number;
  y: number;
  /** Percent of the width: font size 3 to 14 (absent: 7), the widest line 30 to 95 (absent: 88). */
  sizePct: number;
  widthPct: number;
  /** #RRGGBB; absent means the house yellow. */
  color: string;
}

/** A zoom of the clean picture: 1 to 3, centred on the point (x, y) of it (0 to 1). */
export interface PictureCrop {
  zoom: number;
  x: number;
  y: number;
}

export interface PictureSlide {
  /** https presigned GET of the CLEAN picture. */
  url: string;
  /** Absent for a slide that is only zoomed. */
  text?: PictureText;
  /** Absent for a slide that is only text. */
  crop?: PictureCrop;
  /** The clean picture's size in pixels when it is not the frame's shape: the crop is then cut from the whole picture. */
  picture?: { width: number; height: number };
  /** https presigned PUT for the picture with its text. */
  output: { url: string; contentType: "image/jpeg" };
}

export interface PicturesJob {
  kind: "pictures";
  jobId: string;
  /** Output height in pixels (the width is always 1080). */
  height: number;
  slides: PictureSlide[];
  callbackUrl?: string;
  owner?: string;
}

/** What a pictures job ends with: each written picture's size and pixels, in the job's slide order. */
export interface PicturesResult {
  ok: true;
  /**
   * `cropped`: the slide had a `crop` and it was applied; `fitted`: the slide had a `picture` and was cut from the whole
   * picture (an older worker never says either, which is how the app knows).
   */
  pictures: Array<{ sizeBytes: number; width: number; height: number; cropped?: boolean; fitted?: boolean }>;
  computeSeconds: number;
}

const BAD_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

function validPictureText(v: unknown, at: string): { text: PictureText } | { error: string } {
  if (!isRecord(v)) return { error: `${at} needs "text" with "value", "x" and "y".` };
  const value = typeof v.value === "string" ? v.value.trim() : "";
  const chars = [...value].length;
  if (chars < 1 || chars > PICTURE_TEXT_MAX_CHARS) return { error: `${at} needs "text.value" of 1 to ${PICTURE_TEXT_MAX_CHARS} characters.` };
  if (BAD_CONTROL.test(value)) return { error: `${at}: "text.value" may only use line breaks as control characters.` };
  if (!finite(v.x) || v.x < 10 || v.x > 90) return { error: `${at}: "text.x" must be from 10 to 90.` };
  if (!finite(v.y) || v.y < 5 || v.y > 95) return { error: `${at}: "text.y" must be from 5 to 95.` };
  const sizePct = v.sizePct === undefined ? TEXT_DEFAULT_SIZE_PCT : v.sizePct;
  if (!finite(sizePct) || sizePct < TEXT_MIN_SIZE_PCT || sizePct > TEXT_MAX_SIZE_PCT) return { error: `${at}: "text.sizePct" must be from ${TEXT_MIN_SIZE_PCT} to ${TEXT_MAX_SIZE_PCT}.` };
  const widthPct = v.widthPct === undefined ? TEXT_DEFAULT_WIDTH_PCT : v.widthPct;
  if (!finite(widthPct) || widthPct < TEXT_MIN_WIDTH_PCT || widthPct > TEXT_MAX_WIDTH_PCT) return { error: `${at}: "text.widthPct" must be from ${TEXT_MIN_WIDTH_PCT} to ${TEXT_MAX_WIDTH_PCT}.` };
  const color = v.color === undefined ? TEXT_DEFAULT_COLOR : v.color;
  if (typeof color !== "string" || !HEX_COLOR.test(color)) return { error: `${at}: "text.color" must be a colour like #E3A838.` };
  return { text: { value, x: v.x, y: v.y, sizePct, widthPct, color: color.toUpperCase() } };
}

function validPictureCrop(v: unknown, at: string): { crop: PictureCrop } | { error: string } {
  if (!isRecord(v)) return { error: `${at}: "crop" needs "zoom", "x" and "y".` };
  if (!finite(v.zoom) || v.zoom < 1 || v.zoom > PICTURE_MAX_ZOOM) return { error: `${at}: "crop.zoom" must be from 1 to ${PICTURE_MAX_ZOOM}.` };
  if (!finite(v.x) || v.x < 0 || v.x > 1) return { error: `${at}: "crop.x" must be from 0 to 1.` };
  if (!finite(v.y) || v.y < 0 || v.y > 1) return { error: `${at}: "crop.y" must be from 0 to 1.` };
  return { crop: { zoom: v.zoom, x: v.x, y: v.y } };
}

function validPictureSize(v: unknown, at: string): { picture: { width: number; height: number } } | { error: string } {
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 2 && n <= PICTURE_MAX_SOURCE_SIDE;
  if (!isRecord(v) || !ok(v.width) || !ok(v.height)) return { error: `${at}: "picture" needs "width" and "height", whole numbers of pixels from 2 to ${PICTURE_MAX_SOURCE_SIDE}.` };
  return { picture: { width: v.width, height: v.height } };
}

/**
 * The part of a `width` x `height` picture a crop shows, in whole even pixels: the same arithmetic as lib/reels/slide-frame.ts
 * cropRect. Without `shape` the picture is the frame's own shape (w = width / zoom); with it, the largest rectangle of that
 * shape inside the picture is divided by the zoom. The whole picture when there is nothing to crop.
 */
export function cropRect(crop: PictureCrop | null, width: number, height: number, shape?: { width: number; height: number }): { left: number; top: number; w: number; h: number } {
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
  const evenDown = (n: number) => n - (n % 2);
  const evenNear = (n: number) => Math.round(n / 2) * 2;
  const zoom = crop && crop.zoom > 1 ? crop.zoom : 1;
  let bw = width;
  let bh = height;
  if (shape && shape.width > 0 && shape.height > 0) {
    const ratio = shape.width / shape.height;
    const w = Math.min(width, height * ratio);
    const h = Math.min(height, width / ratio);
    bw = width - w < 1 ? width : w;
    bh = height - h < 1 ? height : h;
  }
  if (zoom === 1 && bw === width && bh === height) return { left: 0, top: 0, w: width, h: height };
  const x = crop?.x ?? 0.5;
  const y = crop?.y ?? 0.5;
  const w = clamp(evenNear(bw / zoom), 2, evenDown(width));
  const h = clamp(evenNear(bh / zoom), 2, evenDown(height));
  return { left: clamp(evenNear(x * width - w / 2), 0, evenDown(width - w)), top: clamp(evenNear(y * height - h / 2), 0, evenDown(height - h)), w, h };
}

/** The height and slides of a pictures job, or the plain sentence that says what is wrong. */
export function validPictures(raw: Record<string, unknown>, opts: ValidateOptions): { height: number; slides: PictureSlide[] } | { error: string } {
  const height = raw.height;
  if (typeof height !== "number" || !Number.isInteger(height) || height < PICTURE_MIN_HEIGHT || (height > PICTURE_MAX_HEIGHT && height !== PICTURE_STORY_HEIGHT)) {
    return { error: `"height" must be a whole number of pixels from ${PICTURE_MIN_HEIGHT} to ${PICTURE_MAX_HEIGHT}, or ${PICTURE_STORY_HEIGHT} for a Story.` };
  }
  if (!Array.isArray(raw.slides) || raw.slides.length < 1 || raw.slides.length > MAX_PICTURES) return { error: `"slides" must hold 1 to ${MAX_PICTURES} pictures.` };
  const slides: PictureSlide[] = [];
  for (let i = 0; i < raw.slides.length; i++) {
    const s: unknown = raw.slides[i];
    const at = `Picture ${i + 1}`;
    if (!isRecord(s)) return { error: `${at} must be an object.` };
    const url = validUrl(s.url, opts);
    if (!url) return { error: `${at} needs an https url.` };
    const out = isRecord(s.output) && s.output.contentType === "image/jpeg" ? validUrl(s.output.url, opts) : null;
    if (!out) return { error: `${at} needs "output" with an https "url" and "contentType" image/jpeg.` };
    // A slide needs text, a crop or both; a crop alone may leave "text" out (null is not leaving it out). A `picture` comes with a crop (centred when it has none).
    const picture = s.picture === undefined ? null : validPictureSize(s.picture, at);
    if (picture && "error" in picture) return picture;
    const crop = s.crop === undefined ? (picture ? { crop: { zoom: 1, x: 0.5, y: 0.5 } } : null) : validPictureCrop(s.crop, at);
    if (crop && "error" in crop) return crop;
    const text = crop && s.text === undefined ? null : validPictureText(s.text, at);
    if (text && "error" in text) return text;
    slides.push({ url, ...(text ? { text: text.text } : {}), ...(crop ? { crop: crop.crop } : {}), ...(picture ? { picture: picture.picture } : {}), output: { url: out, contentType: "image/jpeg" } });
  }
  return { height, slides };
}

/**
 * One picture with its zoom and text: the first frame of the source framed to 1080 x `height` (see the top of this file:
 * scaled to fill and cropped from the centre then zoomed by `crop`, or, with `picture`, cut from the whole picture to its
 * crop rectangle and scaled), the text (when it has any) drawn over it, written as a baseline JPEG at quality 2 with every
 * piece of metadata dropped (no Exif, XMP, IPTC or encoder comment).
 */
export function pictureArgs(url: string, height: number, text: ShotText | null, out: string, crop?: PictureCrop, picture?: { width: number; height: number }): string[] {
  const burn = text ? drawtextFilters(text) : "";
  let frame: string;
  if (picture) {
    // Scaled to the size the app measured first (a no-op when it is that size), so the rectangle is always inside it.
    const r = cropRect(crop ?? null, picture.width, picture.height, { width: PICTURE_WIDTH, height });
    frame = `scale=${picture.width}:${picture.height},crop=${r.w}:${r.h}:${r.left}:${r.top},scale=${PICTURE_WIDTH}:${height}:flags=lanczos`;
  } else {
    const r = crop && crop.zoom > 1 ? cropRect(crop, PICTURE_WIDTH, height) : null;
    const zoom = r ? `,crop=${r.w}:${r.h}:${r.left}:${r.top},scale=${PICTURE_WIDTH}:${height}:flags=lanczos` : "";
    frame = `scale=${PICTURE_WIDTH}:${height}:force_original_aspect_ratio=increase,crop=${PICTURE_WIDTH}:${height}${zoom}`;
  }
  const vf = `${frame},setsar=1${burn ? `,${burn}` : ""}`;
  return [
    "-v", "error", "-y", ...NET_ARGS, "-i", url, "-map", "0:v:0", "-frames:v", "1", "-vf", vf,
    "-q:v", "2", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-f", "image2", "-update", "1", out,
  ];
}

/** The size of a written picture. */
export const pictureCheckArgs = (file: string): string[] => ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-print_format", "json", file];
