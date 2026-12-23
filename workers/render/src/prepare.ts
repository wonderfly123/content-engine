/**
 * The `prepare` job: one picture the reviewer added to a carousel (an upload from their computer or a library original:
 * JPEG, PNG, HEIC/HEIF or WebP) made into a clean slide. The source is read from its presigned link, turned upright
 * (a JPEG's Exif orientation is applied here, a HEIC is decoded upright by heif-convert), scaled to fill
 * `width` x `height` and cropped around the focus point (x, y from 0 to 1; 0.5 is the centre), and written as a JPEG at
 * quality 2 with every piece of metadata dropped, then PUT to its own presigned link. The answer has the same shape as a
 * `pictures` job's (one picture).
 * With `whole: true` the picture is NOT cropped to the frame: it is scaled to cover `width` x `height` and kept whole
 * (a side longer than PREPARE_MAX_SIDE is cut down to it from the centre, both sides rounded down to even), so the answer's
 * size may be larger than `width` x `height`. A worker from before `whole` ignores it and answers exactly
 * `width` x `height`, which is how the app tells.
 * Pure: no Cloudflare or Node imports (vitest runs it as is, the container with Node's type stripping).
 */
import { finite, isRecord, validUrl, type ValidateOptions } from "./links.ts";

export const PREPARE_WIDTH = 1080;
export const PREPARE_MIN_HEIGHT = 566;
export const PREPARE_MAX_HEIGHT = 1350;
export const PREPARE_STORY_HEIGHT = 1920;
/** The longest side a whole picture keeps. */
export const PREPARE_MAX_SIDE = 4096;
/** The largest source the container downloads (the app caps uploads at 50 MB; a library original may be a little bigger). */
export const PREPARE_MAX_SOURCE_BYTES = 120 * 1024 * 1024;

export interface PrepareJob {
  kind: "prepare";
  jobId: string;
  /** Output size in pixels: the width is always 1080, the height 566 (1.91:1) to 1350 (4:5), or 1920 (a Story). */
  width: number;
  height: number;
  /** https presigned GET of the source picture. */
  source: { url: string };
  /** The point of the picture kept in view when it is cropped: 0 to 1 across and down (0.5, 0.5 is the centre). */
  focus: { x: number; y: number };
  /** Keep the whole picture (scaled to cover the frame) instead of cropping it to the frame. */
  whole?: true;
  /** https presigned PUT of the clean slide. */
  output: { url: string; contentType: "image/jpeg" };
  callbackUrl?: string;
  owner?: string;
}

/** The fields of a prepare job, or the plain sentence that says what is wrong. */
export function validPrepare(raw: Record<string, unknown>, opts: ValidateOptions): Omit<PrepareJob, "kind" | "jobId" | "callbackUrl" | "owner"> | { error: string } {
  if (raw.width !== PREPARE_WIDTH) return { error: `"width" must be ${PREPARE_WIDTH}.` };
  const height = raw.height;
  if (typeof height !== "number" || !Number.isInteger(height) || height < PREPARE_MIN_HEIGHT || (height > PREPARE_MAX_HEIGHT && height !== PREPARE_STORY_HEIGHT)) {
    return { error: `"height" must be a whole number of pixels from ${PREPARE_MIN_HEIGHT} to ${PREPARE_MAX_HEIGHT}, or ${PREPARE_STORY_HEIGHT} for a Story.` };
  }
  const url = isRecord(raw.source) ? validUrl(raw.source.url, opts) : null;
  if (!url) return { error: '"source.url" must be an https link.' };
  const focus = raw.focus === undefined ? { x: 0.5, y: 0.5 } : raw.focus;
  if (!isRecord(focus) || !finite(focus.x) || !finite(focus.y) || focus.x < 0 || focus.x > 1 || focus.y < 0 || focus.y > 1) return { error: '"focus" needs "x" and "y" from 0 to 1.' };
  const out = isRecord(raw.output) && raw.output.contentType === "image/jpeg" ? validUrl(raw.output.url, opts) : null;
  if (!out) return { error: '"output" needs an https "url" and "contentType" image/jpeg.' };
  if (raw.whole !== undefined && raw.whole !== true) return { error: '"whole" must be true when it is sent.' };
  return { width: PREPARE_WIDTH, height, source: { url }, focus: { x: focus.x, y: focus.y }, ...(raw.whole === true ? { whole: true as const } : {}), output: { url: out, contentType: "image/jpeg" } };
}

export type ImageType = "jpeg" | "png" | "webp" | "heif";

const ascii = (b: Uint8Array, from: number, to: number): string => String.fromCharCode(...b.subarray(from, to));
const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);

/** What the first bytes of a file say it is, or null for anything that is not a picture this job reads. */
export function sniffImage(head: Uint8Array): ImageType | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (head.length >= 8 && head[0] === 0x89 && ascii(head, 1, 4) === "PNG" && head[4] === 0x0d && head[5] === 0x0a) return "png";
  if (head.length >= 12 && ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return "webp";
  if (head.length >= 12 && ascii(head, 4, 8) === "ftyp") {
    if (HEIF_BRANDS.has(ascii(head, 8, 12))) return "heif";
    // The major brand may be something else with heic or mif1 among the compatible brands.
    const size = (head[0] << 24) | (head[1] << 16) | (head[2] << 8) | head[3];
    const end = Math.min(head.length, size > 16 ? size : 0);
    for (let i = 16; i + 4 <= end; i += 4) if (HEIF_BRANDS.has(ascii(head, i, i + 4))) return "heif";
  }
  return null;
}

/**
 * A JPEG's Exif orientation (1 to 8; 1 when there is none or it cannot be read). Every read is bounds-checked, so a
 * cut-off or lying file gives 1.
 */
export function exifOrientation(head: Uint8Array): number {
  if (head.length < 4 || head[0] !== 0xff || head[1] !== 0xd8) return 1;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let i = 2;
  while (i + 4 <= head.length) {
    if (head[i] !== 0xff) return 1;
    const marker = head[i + 1];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xff) { i += marker === 0xff ? 1 : 2; continue; }
    if (marker === 0xda || marker === 0xd9) return 1;
    const length = view.getUint16(i + 2);
    if (length < 2) return 1;
    const start = i + 4;
    if (marker === 0xe1 && start + 14 <= head.length && ascii(head, start, start + 4) === "Exif" && head[start + 4] === 0 && head[start + 5] === 0) {
      return tiffOrientation(view, start + 6, Math.min(head.length, i + 2 + length));
    }
    i += 2 + length;
  }
  return 1;
}

function tiffOrientation(view: DataView, tiff: number, end: number): number {
  if (tiff + 8 > end) return 1;
  const order = String.fromCharCode(view.getUint8(tiff), view.getUint8(tiff + 1));
  if (order !== "II" && order !== "MM") return 1;
  const little = order === "II";
  if (view.getUint16(tiff + 2, little) !== 42) return 1;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return 1;
  const count = view.getUint16(ifd, little);
  for (let n = 0; n < count; n++) {
    const entry = ifd + 2 + n * 12;
    if (entry + 12 > end) return 1;
    if (view.getUint16(entry, little) === 0x0112) {
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** The filters that turn a picture with this Exif orientation upright, or null for 1 (already upright). */
export function orientationFilter(orientation: number): string | null {
  switch (orientation) {
    case 2: return "hflip";
    case 3: return "hflip,vflip";
    case 4: return "vflip";
    case 5: return "transpose=0";
    case 6: return "transpose=1";
    case 7: return "transpose=3";
    case 8: return "transpose=2";
    default: return null;
  }
}

const fixed = (n: number): string => (Math.round(n * 10000) / 10000).toString();

/** Whether a made picture is the size the job asked for: exactly the frame, or (whole) covering it with no side over PREPARE_MAX_SIDE. */
export const preparedSizeOk = (job: Pick<PrepareJob, "width" | "height" | "whole">, width: number, height: number): boolean =>
  job.whole ? width >= job.width && height >= job.height && Math.max(width, height) <= PREPARE_MAX_SIDE : width === job.width && height === job.height;

/**
 * The clean slide from a local file the container downloaded (only the file protocol is allowed): upright (`orientation`, applied by hand, so ffmpeg's own autorotate is
 * off and nothing turns twice), scaled to fill width x height, cropped around the focus (or, `whole`, kept whole and cut
 * only past PREPARE_MAX_SIDE), quality 2, no metadata.
 */
export function prepareArgs(input: string, job: Pick<PrepareJob, "width" | "height" | "focus" | "whole">, orientation: number, out: string): string[] {
  const { width: w, height: h, focus } = job;
  const turn = orientationFilter(orientation);
  const max = PREPARE_MAX_SIDE;
  const vf = [
    ...(turn ? [turn] : []),
    `scale=${w}:${h}:force_original_aspect_ratio=increase`,
    job.whole ? `crop='trunc(min(iw,${max})/2)*2':'trunc(min(ih,${max})/2)*2'` : `crop=${w}:${h}:(iw-${w})*${fixed(focus.x)}:(ih-${h})*${fixed(focus.y)}`,
    "setsar=1",
    "format=yuvj420p",
  ].join(",");
  return [
    "-v", "error", "-y", "-protocol_whitelist", "file", "-noautorotate", "-i", input, "-frames:v", "1", "-vf", vf,
    "-q:v", "2", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-f", "image2", "-update", "1", out,
  ];
}

/** heif-convert (libheif) writes a HEIC as a PNG, upright (it applies the picture's own rotation and mirroring). */
export const heifConvertArgs = (input: string, out: string): string[] => [input, out];
