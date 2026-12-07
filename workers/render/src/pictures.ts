/**
 * The `pictures` job: text burned into copies of a carousel's clean slides. Each slide is read from its presigned link,
 * scaled and cropped to fill 1080 x `height` (1350 for 4:5; the app sends the slides' own shape), its one block of text
 * drawn exactly as the video's opening text is (src/text.ts: same wrap table, sizes in percent of the 1080 width, centre
 * at x%, y% of the picture), and written as a JPEG at quality 2 with no metadata, then PUT to its own presigned link.
 * Pure: no Cloudflare or Node imports (vitest runs it as is, the container with Node's type stripping). Text reaches
 * ffmpeg only through `textfile=` (src/text.ts drawtextFilters), never inside a filter string.
 */
import { finite, isRecord, validUrl, type ValidateOptions } from "./links.ts";
import { NET_ARGS } from "./plan.ts";
import { drawtextFilters, TEXT_DEFAULT_COLOR, TEXT_DEFAULT_SIZE_PCT, TEXT_DEFAULT_WIDTH_PCT, TEXT_FRAME_WIDTH, TEXT_MAX_SIZE_PCT, TEXT_MAX_WIDTH_PCT, TEXT_MIN_SIZE_PCT, TEXT_MIN_WIDTH_PCT, type ShotText } from "./text.ts";

/** Instagram takes at most 10 pictures in one carousel. */
export const MAX_PICTURES = 10;
/** Every picture is 1080 wide; its height is from 566 (1.91:1) to 1350 (4:5). */
export const PICTURE_WIDTH = TEXT_FRAME_WIDTH;
export const PICTURE_MIN_HEIGHT = 566;
export const PICTURE_MAX_HEIGHT = 1350;
export const PICTURE_TEXT_MAX_CHARS = 120;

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

export interface PictureSlide {
  /** https presigned GET of the CLEAN picture. */
  url: string;
  text: PictureText;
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
  pictures: Array<{ sizeBytes: number; width: number; height: number }>;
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

/** The height and slides of a pictures job, or the plain sentence that says what is wrong. */
export function validPictures(raw: Record<string, unknown>, opts: ValidateOptions): { height: number; slides: PictureSlide[] } | { error: string } {
  const height = raw.height;
  if (typeof height !== "number" || !Number.isInteger(height) || height < PICTURE_MIN_HEIGHT || height > PICTURE_MAX_HEIGHT) {
    return { error: `"height" must be a whole number of pixels from ${PICTURE_MIN_HEIGHT} to ${PICTURE_MAX_HEIGHT}.` };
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
    const text = validPictureText(s.text, at);
    if ("error" in text) return text;
    slides.push({ url, text: text.text, output: { url: out, contentType: "image/jpeg" } });
  }
  return { height, slides };
}

/**
 * One picture with its text: the first frame of the source, scaled to fill 1080 x `height` and cropped from the centre,
 * the text drawn over it, written as a baseline JPEG at quality 2 with every piece of metadata dropped (no Exif, XMP,
 * IPTC or encoder comment).
 */
export function pictureArgs(url: string, height: number, text: ShotText, out: string): string[] {
  const burn = drawtextFilters(text);
  const vf = `scale=${PICTURE_WIDTH}:${height}:force_original_aspect_ratio=increase,crop=${PICTURE_WIDTH}:${height},setsar=1${burn ? `,${burn}` : ""}`;
  return [
    "-v", "error", "-y", ...NET_ARGS, "-i", url, "-map", "0:v:0", "-frames:v", "1", "-vf", vf,
    "-q:v", "2", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-f", "image2", "-update", "1", out,
  ];
}

/** The size of a written picture. */
export const pictureCheckArgs = (file: string): string[] => ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-print_format", "json", file];
