/**
 * The pure part of the frames service, shared by the Worker (src/index.ts) and the container's server
 * (container/server.ts): the job contract, the bearer check, the callback signature, and the frame plan with
 * its ffmpeg argument lists. No Cloudflare or Node imports, so vitest runs it as is (test/plan.test.ts) and the
 * container runs it with Node's type stripping (erasable TypeScript only: no enums, no parameter properties).
 *
 * The contract is the Modal frames endpoint's (workers/optimize/app.py `frames_submit` and `frames`), so the
 * app can point at either: same body, same bearer secret, same callback body and X-Nekter-Signature.
 */

// ---- the job ---------------------------------------------------------------------------------------------

export const JOB_KEYS = ["jobId", "assetId", "sourceUrl", "sheetUrl", "thumbUrl", "callbackUrl"] as const;
export const URL_KEYS = ["sourceUrl", "sheetUrl", "thumbUrl", "callbackUrl"] as const;
/** Every field is a string of 1 to 8191 characters (app.py `_valid_frames_job`). */
export const MAX_FIELD_CHARS = 8192;
/** A job body is six short fields; anything bigger is not one. */
export const MAX_BODY_CHARS = 64 * 1024;

export interface FramesJob {
  jobId: string;
  assetId: string;
  sourceUrl: string;
  sheetUrl: string;
  thumbUrl: string;
  callbackUrl: string;
}

/** The job with only its six fields, or null: every field a bounded string, every link https (app.py `_valid_frames_job`). */
export function validFramesJob(job: unknown): FramesJob | null {
  if (!job || typeof job !== "object" || Array.isArray(job)) return null;
  const j = job as Record<string, unknown>;
  for (const k of JOB_KEYS) {
    const v = j[k];
    if (typeof v !== "string" || v.length === 0 || v.length >= MAX_FIELD_CHARS) return null;
  }
  for (const k of URL_KEYS) if (!(j[k] as string).startsWith("https://")) return null;
  return { jobId: j.jobId as string, assetId: j.assetId as string, sourceUrl: j.sourceUrl as string, sheetUrl: j.sheetUrl as string, thumbUrl: j.thumbUrl as string, callbackUrl: j.callbackUrl as string };
}

// ---- secrets ---------------------------------------------------------------------------------------------

const encoder = new TextEncoder();

const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * Whether the Authorization header is exactly "Bearer <secret>", compared in constant time: both sides are hashed
 * first, so neither the length nor the first differing byte shows in the timing (app.py uses hmac.compare_digest).
 */
export async function bearerMatches(header: string | null, secret: string): Promise<boolean> {
  if (!secret) return false;
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", encoder.encode(header ?? "")), crypto.subtle.digest("SHA-256", encoder.encode(`Bearer ${secret}`))]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** Hex HMAC-SHA256 of the raw body: the X-Nekter-Signature the app checks (lib/media/worker-signature.ts). */
export async function signBody(secret: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
}

export const SIGNATURE_HEADER = "X-Nekter-Signature";

// ---- the result and the callback -------------------------------------------------------------------------

/** What the container answers for one job. `error` never holds a link. */
export interface FramesResult {
  ok: boolean;
  durationSec?: number;
  /** The displayed size (rotation applied); each only when known. */
  width?: number;
  height?: number;
  error?: string;
}

/** A pixel size the app will accept: a whole number from 1 to 32768 (the app's callback check allows the same). */
export const validPixels = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 32768;

/** The callback body, in app.py's key order, with the size appended: { jobId, assetId, ok, durationSec?, error?, width?, height? }. */
export function callbackBody(job: Pick<FramesJob, "jobId" | "assetId">, result: FramesResult): string {
  const body: Record<string, unknown> = { jobId: job.jobId, assetId: job.assetId, ok: result.ok };
  if (result.ok && typeof result.durationSec === "number") body.durationSec = result.durationSec;
  if (!result.ok) body.error = result.error ?? "Taking frames failed.";
  if (result.ok && validPixels(result.width) && validPixels(result.height)) {
    body.width = result.width;
    body.height = result.height;
  }
  return JSON.stringify(body);
}

/** A message safe to send back: no links, at most 200 characters. */
export const safeMessage = (text: string): string => text.replace(/[a-z][a-z0-9+.-]*:\/\/\S*[^\s:,.]/gi, "[link]").trim().slice(0, 200);

// ---- retries ---------------------------------------------------------------------------------------------

/** Times the container is asked to take a job's frames when the container itself fails (not the clip). */
export const MAX_FRAME_ATTEMPTS = 3;
/** Times the callback is tried while the app answers 5xx or cannot be reached (app.py tries 4 times). */
export const MAX_CALLBACK_ATTEMPTS = 6;

/** Wait before try number `attempt + 1`: 2 s, 4 s, 8 s ... capped at 5 minutes. */
export const retryDelayMs = (attempt: number): number => Math.min(5 * 60_000, 2000 * 2 ** Math.max(0, attempt - 1));

/** Which of the `size` runners takes a job: a stable hash of the job id, so a resent job lands on the same runner. */
export function runnerName(jobId: string, size: number): string {
  const n = Math.max(1, Math.floor(size) || 1);
  let h = 2166136261;
  for (let i = 0; i < jobId.length; i++) h = Math.imul(h ^ jobId.charCodeAt(i), 16777619) >>> 0;
  return `runner-${h % n}`;
}

export const INSTANCE_TYPES = ["lite", "basic", "standard-1", "standard-2", "standard-3", "standard-4"] as const;
export type InstanceType = (typeof INSTANCE_TYPES)[number];

/** The instance type from the Worker's FRAMES_INSTANCE var; anything unknown is standard-2 (1 vCPU, 6 GiB). */
export const instanceType = (value: string | undefined): InstanceType => (INSTANCE_TYPES as readonly string[]).includes(value?.trim() ?? "") ? (value!.trim() as InstanceType) : "standard-2";

/** The pool size from the Worker's FRAMES_POOL_SIZE var: 1 to 32, default 4. */
export const poolSize = (value: string | undefined): number => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 32 ? n : 4;
};

// ---- the frame plan (lib/assets/sheet.ts and app.py `frames`) ---------------------------------------------

/** Over this many whole seconds a clip gets twelve frames tiled 4x3 (lib/assets/sheet.ts LONG_VIDEO_SECONDS). */
export const LONG_VIDEO_SECONDS = 20;
/** Every frame letterboxed into the same vertical box, so horizontal clips tile cleanly too (app.py FRAME_BOX). */
export const FRAME_BOX = "scale=360:640:force_original_aspect_ratio=decrease,pad=360:640:(ow-iw)/2:(oh-ih)/2:black";
/** Twelve frames are smaller, so the 4x3 sheet stays inside the model's picture size (app.py FRAME_BOX_LONG). */
export const FRAME_BOX_LONG = "scale=270:480:force_original_aspect_ratio=decrease,pad=270:480:(ow-iw)/2:(oh-ih)/2:black";
/** The thumbnail: one frame from the middle, 540 px wide. */
export const THUMB_FILTER = "scale=540:-2";
/** JPEG quality for every picture (ffmpeg -q:v). */
export const JPEG_QUALITY = "4";
/** One whole job, as on Modal (FRAMES_TIMEOUT_SEC). */
export const JOB_TIMEOUT_MS = 10 * 60_000;
/** One ffmpeg or ffprobe call (app.py gives frames and the thumbnail 120 s, the tiling 60 s). */
export const STEP_TIMEOUT_MS = 120_000;
/** Input protocols ffmpeg may use: the presigned link and the frames on disk. */
export const PROTOCOLS = "file,http,https,tcp,tls,crypto";

export interface FramePlan {
  frames: number;
  columns: number;
  rows: number;
  /** ffmpeg tile filter, e.g. "tile=3x2". */
  tile: string;
  box: string;
  boxWidth: number;
  boxHeight: number;
  /** Seconds into the clip, one per frame. */
  times: number[];
}

/** Same rule as sheetShape: whole seconds (rounded) over 20. */
export const isLongClip = (durationSec: number): boolean => Number.isFinite(durationSec) && Math.round(durationSec) > LONG_VIDEO_SECONDS;

/** Seconds for each of `n` frames: the middle of `n` equal slices, never past the end (lib/assets/sheet.ts frameTimes, no inset). */
export function frameTimes(durationSec: number, n: number): number[] {
  if (!(durationSec > 0.2)) return [0];
  return Array.from({ length: n }, (_, i) => Math.min(durationSec - 0.1, ((i + 0.5) / n) * durationSec));
}

/** The frames, their box and their tiling for a clip of this length. */
export function planFrames(durationSec: number): FramePlan {
  const long = isLongClip(durationSec);
  const columns = long ? 4 : 3;
  const rows = long ? 3 : 2;
  const frames = columns * rows;
  return {
    frames,
    columns,
    rows,
    tile: `tile=${columns}x${rows}`,
    box: long ? FRAME_BOX_LONG : FRAME_BOX,
    boxWidth: long ? 270 : 360,
    boxHeight: long ? 480 : 640,
    times: frameTimes(durationSec, frames),
  };
}

// ---- ffmpeg argument lists ---------------------------------------------------------------------------------
// ffmpeg reads the presigned link itself: with -ss before -i it seeks with ranged requests, so a multi-GB clip is
// never downloaded whole. It applies the file's rotation by itself (an iPhone clip stored sideways comes out
// upright) and decodes HEVC; HDR is not tone-mapped, exactly as on Modal.

export const probeArgs = (source: string): string[] => ["-v", "error", "-protocol_whitelist", PROTOCOLS, "-print_format", "json", "-show_format", "-show_streams", source];

export const frameArgs = (source: string, seconds: number, box: string, out: string): string[] => [
  "-v", "error", "-y", "-protocol_whitelist", PROTOCOLS, "-ss", seconds.toFixed(3), "-i", source, "-frames:v", "1", "-vf", box, "-q:v", JPEG_QUALITY, out,
];

/** Tiles f0.jpg, f1.jpg ... (a printf pattern such as "/tmp/x/f%d.jpg") into one sheet. */
export const tileArgs = (pattern: string, tile: string, out: string): string[] => ["-v", "error", "-y", "-i", pattern, "-vf", tile, "-frames:v", "1", "-q:v", JPEG_QUALITY, out];

export const thumbArgs = (source: string, durationSec: number, out: string): string[] => [
  "-v", "error", "-y", "-protocol_whitelist", PROTOCOLS, "-ss", (durationSec / 2).toFixed(3), "-i", source, "-frames:v", "1", "-vf", THUMB_FILTER, "-q:v", JPEG_QUALITY, out,
];

/** The clip's length from ffprobe's JSON (format.duration), 0 when it has none. */
export function durationOf(probe: unknown): number {
  const d = Number((probe as { format?: { duration?: unknown } } | null)?.format?.duration);
  return Number.isFinite(d) && d > 0 ? d : 0;
}

interface ProbedVideoStream {
  codec_type?: unknown;
  width?: unknown;
  height?: unknown;
  side_data_list?: Array<{ rotation?: unknown }>;
  tags?: { rotate?: unknown };
}

/**
 * The video's displayed size from ffprobe's JSON (-show_streams): the first video stream's width and height, swapped
 * when its rotation (the display matrix's side data, else the old `rotate` tag) is 90 or 270 degrees either way.
 * null when there is no video stream or its size is not a positive whole number.
 * The app has the same rule in lib/assets/video-size.ts (workers/frames/test/plan.test.ts pins both to the same cases).
 */
export function displayedSizeOf(probe: unknown): { width: number; height: number } | null {
  const streams = (probe as { streams?: unknown } | null)?.streams;
  if (!Array.isArray(streams)) return null;
  const s = (streams as ProbedVideoStream[]).find((x) => x && x.codec_type === "video" && validPixels(x.width) && validPixels(x.height));
  if (!s) return null;
  const width = s.width as number;
  const height = s.height as number;
  const fromMatrix = s.side_data_list?.find((d) => d && d.rotation !== undefined)?.rotation;
  const rotation = Number(fromMatrix ?? s.tags?.rotate ?? 0);
  const turns = Number.isFinite(rotation) ? ((Math.round(rotation) % 360) + 360) % 360 : 0;
  return turns === 90 || turns === 270 ? { width: height, height: width } : { width, height };
}
