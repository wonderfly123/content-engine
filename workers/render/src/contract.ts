/**
 * The contract of the render service, shared by the Worker (src/index.ts) and the container (container/*.ts):
 * the two job kinds with their strict validation, the bearer check, the callback body and its signature, and
 * the retry and pool helpers. No Cloudflare or Node imports, so vitest runs it as is (test/*.test.ts) and the
 * container runs it with Node's type stripping (erasable TypeScript only: no enums, no parameter properties).
 *
 * Nothing in this file knows which app calls it. Copying the service into another app changes names only
 * (README.md, "Using this in another app").
 */
import { finite, isRecord, validUrl, MAX_URL_CHARS, type ValidateOptions } from "./links.ts";
import { MAX_OUTPUT_SECONDS, shotFrames, FPS } from "./plan.ts";
import { cleanReport, validReport, type RenderReport, type ReportResult } from "./report.ts";
import {
  CAPTION_DEFAULT_SIZE_PCT, CAPTION_DEFAULT_Y, TEXT_DEFAULT_COLOR, TEXT_DEFAULT_SIZE_PCT, TEXT_DEFAULT_WIDTH_PCT, TEXT_MAX_SIZE_PCT, TEXT_MAX_WIDTH_PCT, TEXT_MIN_SIZE_PCT, TEXT_MIN_WIDTH_PCT,
} from "./text.ts";
import { validTranscribe, type TranscribeSource, type TranscriptSegment } from "./transcribe.ts";

export { validUrl, MAX_URL_CHARS, type ValidateOptions };

// ---- the jobs ----------------------------------------------------------------------------------------------

export interface RenderClip {
  /** https presigned GET of the ORIGINAL file. */
  url: string;
  /** Seconds into the source where the shot starts. */
  in: number;
  /** Seconds of source the shot uses. */
  dur: number;
  /** Playback speed (> 0, at most 2000). */
  speed: number;
  /** Horizontal crop position 0..1 for sources that are not 9:16; null means centred. */
  cropX: number | null;
  /** Keep the clip's own sound under its place in the timeline. */
  sound: boolean;
  /** A colour LUT for this shot: presigned GET of a .cube, applied with lut3d (absent = none). */
  lut?: { url: string };
}

export interface Output {
  /** https presigned PUT. */
  url: string;
  contentType: "video/mp4";
}

/** The cut's sound bed as used (music after in, gain and fade, plus the processed voice-over, no shot's own sound), uploaded as AAC m4a. */
export interface BedOutput {
  /** https presigned PUT. */
  url: string;
  contentType: "audio/mp4";
}

/** The bed: the audio of a file, from `in` seconds into it, trimmed or padded with silence to the video length. */
export interface RenderAudio {
  url: string;
  /** Seconds into the bed file where the cut starts (0 to 3600); absent means 0. */
  in?: number;
  /** Gain in dB (-30 to 6); absent means 0. */
  gainDb?: number;
  /** Seconds the bed fades out over at the end of the cut (0 to 5); absent means none. */
  fadeOut?: number;
}

/** Opening text burned into the first seconds of the cut: bold, centred lines, no outline or shadow (src/text.ts). */
export interface RenderText {
  /** 1 to 120 characters after trimming; "\n" is a hard line break, no other control character. */
  value: string;
  /** The text shows from 0 until this many seconds into the cut (0.5 to 10, capped to the cut's length). */
  seconds: number;
  /** Centre of the text block as a percentage of the frame width (10 to 90). */
  x: number;
  /** Centre of the text block as a percentage of the frame height (5 to 95). */
  y: number;
  /** Font size as a percentage of the frame width (3 to 14); absent in the job means 7. */
  sizePct: number;
  /** The widest a line may be, as a percentage of the frame width (30 to 95); absent in the job means 88. */
  widthPct: number;
  /** #RRGGBB; absent in the job means the house yellow #E3A838. */
  color: string;
}

/** One caption line: its words and when it shows, in seconds into the CUT. */
export interface RenderCaptionLine {
  from: number;
  to: number;
  /** 1 to 200 characters after trimming, no control character (one paragraph; it is wrapped to the captions' width). */
  text: string;
}

/** The words people say, burned in line by line, centred across the frame at height y, in one style. */
export interface RenderCaptions {
  /** 1 to MAX_CAPTION_LINES lines, in any order. */
  lines: RenderCaptionLine[];
  /** Centre of each line's block as a percentage of the frame height (5 to 95); absent means 70. */
  y: number;
  /** Font size as a percentage of the frame width (3 to 14); absent means 6. */
  sizePct: number;
  /** The widest a line may be, as a percentage of the frame width (30 to 95); absent means 88. */
  widthPct: number;
  /** #RRGGBB; absent means #E3A838. */
  color: string;
}

export interface RenderJob {
  kind: "render";
  jobId: string;
  clips: RenderClip[];
  /** The bed: the audio of this file (from `in`, with gain and fade), trimmed or padded with silence to the video length. */
  audio: RenderAudio | null;
  /** Opening text, or null for none. */
  text: RenderText | null;
  /** A recorded voice-over (audio only) that plays from 0 over the bed, or null for none. */
  voice: { url: string } | null;
  /** Captions, or null for none. */
  captions: RenderCaptions | null;
  output: Output;
  /** Absent only in builder mode (`owner` set): the result is stored for polling instead (README.md). */
  callbackUrl?: string;
  /** Builder mode: who may poll the result (the app sends the brand id). */
  owner?: string;
  /** Also upload the sound bed as used. */
  bedOutput?: BedOutput;
  /** Also measure the finished file and upload frame sheets. */
  report?: RenderReport;
}

export interface ProxyJob {
  kind: "proxy";
  jobId: string;
  source: { url: string };
  output: Output;
  callbackUrl?: string;
  owner?: string;
}

export interface TranscribeJob {
  kind: "transcribe";
  jobId: string;
  source: TranscribeSource;
  /** 2-letter language code, default "en". */
  language: string;
  callbackUrl?: string;
  owner?: string;
}

export type Job = RenderJob | ProxyJob | TranscribeJob;

export const MAX_CLIPS = 200;
/** 200 clips with 4 KiB links is about 850 KB, inside a Durable Object's 2 MB value limit. */
export const MAX_BODY_CHARS = 1024 * 1024;
export const MAX_SPEED = 2000;
export const TEXT_MAX_CHARS = 120;
export const TEXT_MIN_SECONDS = 0.5;
export const TEXT_MAX_SECONDS = 10;
export const MAX_CAPTION_LINES = 400;
export const CAPTION_MAX_CHARS = 200;
/** Seconds; no source in a library is longer than a day. */
const MAX_SOURCE_SECONDS = 86_400;
/** Seconds into the bed file where the cut may start. */
const MAX_BED_IN_SECONDS = 3600;
export const MAX_OWNER_CHARS = 80;

export type Validated = { ok: true; job: Job } | { ok: false; error: string };

const bad = (error: string): Validated => ({ ok: false, error });
const OWNER = /^[A-Za-z0-9_-]{1,80}$/;

function validOutput(v: unknown, opts: ValidateOptions): Output | null {
  if (!isRecord(v) || v.contentType !== "video/mp4") return null;
  const url = validUrl(v.url, opts);
  return url ? { url, contentType: "video/mp4" } : null;
}

function validClip(v: unknown, n: number, opts: ValidateOptions): { clip: RenderClip } | { error: string } {
  const at = `Clip ${n}`;
  if (!isRecord(v)) return { error: `${at} must be an object.` };
  const url = validUrl(v.url, opts);
  if (!url) return { error: `${at} needs an https url.` };
  if (!finite(v.in) || v.in < 0 || v.in > MAX_SOURCE_SECONDS) return { error: `${at} needs "in" as seconds from 0 to ${MAX_SOURCE_SECONDS}.` };
  if (!finite(v.dur) || v.dur <= 0 || v.dur > MAX_SOURCE_SECONDS) return { error: `${at} needs "dur" as seconds above 0.` };
  if (!finite(v.speed) || v.speed <= 0 || v.speed > MAX_SPEED) return { error: `${at} needs "speed" above 0 and at most ${MAX_SPEED}.` };
  const cropX = v.cropX === undefined ? null : v.cropX;
  if (cropX !== null && (!finite(cropX) || cropX < 0 || cropX > 1)) return { error: `${at} needs "cropX" from 0 to 1, or null.` };
  const sound = v.sound === undefined ? false : v.sound;
  if (typeof sound !== "boolean") return { error: `${at} needs "sound" as true or false.` };
  const clip: RenderClip = { url, in: v.in, dur: v.dur, speed: v.speed, cropX, sound };
  if (v.lut !== undefined && v.lut !== null) {
    const lutUrl = isRecord(v.lut) ? validUrl(v.lut.url, opts) : null;
    if (!lutUrl) return { error: `${at} needs "lut.url" as an https link, or "lut" null.` };
    clip.lut = { url: lutUrl };
  }
  return { clip };
}

/** The bed of a render job: its link, and the optional start, gain and fade (only the ones given are kept). */
function validAudio(v: unknown, opts: ValidateOptions): { audio: RenderAudio | null } | { error: string } {
  if (v === null || v === undefined) return { audio: null };
  const url = isRecord(v) ? validUrl(v.url, opts) : null;
  if (!isRecord(v) || !url) return { error: '"audio.url" must be an https link, or "audio" null.' };
  const audio: RenderAudio = { url };
  if (v.in !== undefined) {
    if (!finite(v.in) || v.in < 0 || v.in > MAX_BED_IN_SECONDS) return { error: `"audio.in" must be seconds from 0 to ${MAX_BED_IN_SECONDS}.` };
    audio.in = v.in;
  }
  if (v.gainDb !== undefined) {
    if (!finite(v.gainDb) || v.gainDb < -30 || v.gainDb > 6) return { error: '"audio.gainDb" must be from -30 to 6.' };
    audio.gainDb = v.gainDb;
  }
  if (v.fadeOut !== undefined) {
    if (!finite(v.fadeOut) || v.fadeOut < 0 || v.fadeOut > 5) return { error: '"audio.fadeOut" must be seconds from 0 to 5.' };
    audio.fadeOut = v.fadeOut;
  }
  return { audio };
}

function validBedOutput(v: unknown, opts: ValidateOptions): { bedOutput?: BedOutput } | { error: string } {
  if (v === null || v === undefined) return {};
  const url = isRecord(v) && v.contentType === "audio/mp4" ? validUrl(v.url, opts) : null;
  return url ? { bedOutput: { url, contentType: "audio/mp4" } } : { error: '"bedOutput" needs an https "url" and "contentType" audio/mp4.' };
}

/** Any control character but "\n": C0, DEL and C1. */
const BAD_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
/** Any control character at all (captions are one paragraph each). */
const ANY_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

/** An optional size and line width (percent of the frame width) and #RRGGBB colour, with the defaults when absent. */
function validStyle(v: Record<string, unknown>, at: string, defaults: { sizePct: number; color: string }): { sizePct: number; widthPct: number; color: string } | { error: string } {
  const sizePct = v.sizePct === undefined ? defaults.sizePct : v.sizePct;
  if (!finite(sizePct) || sizePct < TEXT_MIN_SIZE_PCT || sizePct > TEXT_MAX_SIZE_PCT) return { error: `"${at}.sizePct" must be from ${TEXT_MIN_SIZE_PCT} to ${TEXT_MAX_SIZE_PCT}.` };
  const widthPct = v.widthPct === undefined ? TEXT_DEFAULT_WIDTH_PCT : v.widthPct;
  if (!finite(widthPct) || widthPct < TEXT_MIN_WIDTH_PCT || widthPct > TEXT_MAX_WIDTH_PCT) return { error: `"${at}.widthPct" must be from ${TEXT_MIN_WIDTH_PCT} to ${TEXT_MAX_WIDTH_PCT}.` };
  const color = v.color === undefined ? defaults.color : v.color;
  if (typeof color !== "string" || !HEX_COLOR.test(color)) return { error: `"${at}.color" must be a colour like #E3A838.` };
  return { sizePct, widthPct, color: color.toUpperCase() };
}

function validText(v: unknown): { text: RenderText | null } | { error: string } {
  if (v === null || v === undefined) return { text: null };
  if (!isRecord(v)) return { error: '"text" must be an object with "value", "seconds", "x" and "y", or null.' };
  const value = typeof v.value === "string" ? v.value.trim() : "";
  const chars = [...value].length;
  if (chars < 1 || chars > TEXT_MAX_CHARS) return { error: `"text.value" must be 1 to ${TEXT_MAX_CHARS} characters.` };
  if (BAD_CONTROL.test(value)) return { error: '"text.value" may only use line breaks as control characters.' };
  if (!finite(v.seconds) || v.seconds < TEXT_MIN_SECONDS || v.seconds > TEXT_MAX_SECONDS) return { error: `"text.seconds" must be from ${TEXT_MIN_SECONDS} to ${TEXT_MAX_SECONDS}.` };
  if (!finite(v.x) || v.x < 10 || v.x > 90) return { error: '"text.x" must be from 10 to 90.' };
  if (!finite(v.y) || v.y < 5 || v.y > 95) return { error: '"text.y" must be from 5 to 95.' };
  const style = validStyle(v, "text", { sizePct: TEXT_DEFAULT_SIZE_PCT, color: TEXT_DEFAULT_COLOR });
  if ("error" in style) return style;
  return { text: { value, seconds: v.seconds, x: v.x, y: v.y, ...style } };
}

function validCaptions(v: unknown): { captions: RenderCaptions | null } | { error: string } {
  if (v === null || v === undefined) return { captions: null };
  if (!isRecord(v)) return { error: '"captions" must be an object with "lines", or null.' };
  if (!Array.isArray(v.lines) || v.lines.length < 1 || v.lines.length > MAX_CAPTION_LINES) return { error: `"captions.lines" must hold 1 to ${MAX_CAPTION_LINES} lines.` };
  const lines: RenderCaptionLine[] = [];
  for (let i = 0; i < v.lines.length; i++) {
    const l: unknown = v.lines[i];
    const at = `Caption line ${i + 1}`;
    if (!isRecord(l)) return { error: `${at} must be an object with "from", "to" and "text".` };
    const text = typeof l.text === "string" ? l.text.trim() : "";
    const chars = [...text].length;
    if (chars < 1 || chars > CAPTION_MAX_CHARS) return { error: `${at} needs "text" of 1 to ${CAPTION_MAX_CHARS} characters.` };
    if (ANY_CONTROL.test(text)) return { error: `${at} may not hold control characters or line breaks.` };
    if (!finite(l.from) || l.from < 0 || l.from > MAX_OUTPUT_SECONDS) return { error: `${at} needs "from" as seconds from 0 to ${MAX_OUTPUT_SECONDS}.` };
    if (!finite(l.to) || l.to <= l.from || l.to > MAX_OUTPUT_SECONDS) return { error: `${at} needs "to" after "from" and at most ${MAX_OUTPUT_SECONDS}.` };
    lines.push({ from: l.from, to: l.to, text });
  }
  const y = v.y === undefined ? CAPTION_DEFAULT_Y : v.y;
  if (!finite(y) || y < 5 || y > 95) return { error: '"captions.y" must be from 5 to 95.' };
  const style = validStyle(v, "captions", { sizePct: CAPTION_DEFAULT_SIZE_PCT, color: TEXT_DEFAULT_COLOR });
  if ("error" in style) return style;
  return { captions: { lines, y, ...style } };
}

/** The job with only its known fields, or the plain sentence that says what is wrong with it. */
export function validateJob(raw: unknown, opts: ValidateOptions = {}): Validated {
  if (!isRecord(raw)) return bad("The job must be a JSON object.");
  const jobId = raw.jobId;
  if (typeof jobId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(jobId)) return bad('"jobId" must be 8 to 64 letters, digits, dashes or underscores.');
  let owner: string | undefined;
  if (raw.owner !== undefined && raw.owner !== null) {
    if (typeof raw.owner !== "string" || !OWNER.test(raw.owner)) return bad(`"owner" must be 1 to ${MAX_OWNER_CHARS} letters, digits, dashes or underscores.`);
    owner = raw.owner;
  }
  // Only a job with an owner may leave the callback out: its result is then kept for polling.
  const noCallback = (raw.callbackUrl === undefined || raw.callbackUrl === null) && owner !== undefined;
  const callbackUrl = noCallback ? undefined : validUrl(raw.callbackUrl, opts);
  if (!noCallback && !callbackUrl) return bad(owner ? '"callbackUrl" must be an https link, or left out.' : '"callbackUrl" must be an https link.');
  const who = { ...(callbackUrl ? { callbackUrl } : {}), ...(owner ? { owner } : {}) };

  if (raw.kind === "transcribe") {
    const t = validTranscribe(raw, opts);
    if ("error" in t) return bad(t.error);
    return { ok: true, job: { kind: "transcribe", jobId, source: t.source, language: t.language, ...who } };
  }
  const output = validOutput(raw.output, opts);
  if (!output) return bad('"output" needs an https "url" and "contentType" video/mp4.');

  if (raw.kind === "proxy") {
    const url = isRecord(raw.source) ? validUrl(raw.source.url, opts) : null;
    if (!url) return bad('"source.url" must be an https link.');
    return { ok: true, job: { kind: "proxy", jobId, source: { url }, output, ...who } };
  }
  if (raw.kind !== "render") return bad('"kind" must be "render", "proxy" or "transcribe".');

  if (!Array.isArray(raw.clips) || raw.clips.length < 1 || raw.clips.length > MAX_CLIPS) return bad(`"clips" must hold 1 to ${MAX_CLIPS} clips.`);
  const clips: RenderClip[] = [];
  let frames = 0;
  for (let i = 0; i < raw.clips.length; i++) {
    const c = validClip(raw.clips[i], i + 1, opts);
    if ("error" in c) return bad(c.error);
    frames += shotFrames(c.clip.dur, c.clip.speed);
    clips.push(c.clip);
  }
  if (frames > MAX_OUTPUT_SECONDS * FPS) return bad(`The cut would be longer than ${MAX_OUTPUT_SECONDS} seconds.`);
  const audio = validAudio(raw.audio, opts);
  if ("error" in audio) return bad(audio.error);
  const text = validText(raw.text);
  if ("error" in text) return bad(text.error);
  let voice: { url: string } | null = null;
  if (raw.voice !== null && raw.voice !== undefined) {
    const url = isRecord(raw.voice) ? validUrl(raw.voice.url, opts) : null;
    if (!url) return bad('"voice.url" must be an https link, or "voice" null.');
    voice = { url };
  }
  const captions = validCaptions(raw.captions);
  if ("error" in captions) return bad(captions.error);
  const bedOutput = validBedOutput(raw.bedOutput, opts);
  if ("error" in bedOutput) return bad(bedOutput.error);
  let report: RenderReport | undefined;
  if (raw.report !== undefined && raw.report !== null) {
    const r = validReport(raw.report, opts, frames / FPS);
    if ("error" in r) return bad(r.error);
    report = r.report;
  }
  return { ok: true, job: { kind: "render", jobId, clips, audio: audio.audio, text: text.text, voice, captions: captions.captions, output, ...who, ...bedOutput, ...(report ? { report } : {}) } };
}

// ---- secrets -------------------------------------------------------------------------------------------------

const encoder = new TextEncoder();
const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Whether the Authorization header is exactly "Bearer <secret>", compared in constant time (both sides hashed first). */
export async function bearerMatches(header: string | null, secret: string): Promise<boolean> {
  if (!secret) return false;
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", encoder.encode(header ?? "")), crypto.subtle.digest("SHA-256", encoder.encode(`Bearer ${secret}`))]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** Hex HMAC-SHA256 of the raw body: the X-Nekter-Signature value the app checks. The key is the bearer secret, as in the frames service. */
export async function signBody(secret: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
}

export const SIGNATURE_HEADER = "X-Nekter-Signature";

// ---- the result and the callback -----------------------------------------------------------------------------

export type JobResult =
  | {
      ok: true; seconds: number; sizeBytes: number; width: number; height: number; computeSeconds: number;
      /** Render jobs: whether the opening text / the voice-over / the captions were really applied (false when the job had none). */
      text?: boolean; voice?: boolean; captions?: boolean;
      /** Render jobs: the opening text's size and colour as burned (null without text). */
      textSizePct?: number | null; textColor?: string | null;
      /** Render jobs: the line width the opening text and the captions were wrapped to (null without each). */
      textWidthPct?: number | null; captionsWidthPct?: number | null;
      /** Render jobs: bytes of the uploaded sound bed (when the job asked for one). */
      bedSizeBytes?: number;
      /** Render jobs: true when the job had colour LUTs and they were applied (absent otherwise). */
      luts?: boolean;
      /** Render jobs: what the quality report found (when the job asked for one). */
      report?: ReportResult;
    }
  | { ok: false; error: string };

/**
 * The result of a transcribe job. The container's own answer carries `audioBase64` (the mp3, for the runner to hand to
 * Workers AI in the same step); what the runner concludes with, stores and sends never does.
 */
export interface TranscribeResult {
  ok: true;
  /** Seconds of audio read. */
  seconds: number;
  hasAudio: boolean;
  meanDb: number | null;
  maxDb: number | null;
  computeSeconds: number;
  /** The words; with no audio stream "" and []. Absent in the container's answer. */
  text?: string;
  segments?: TranscriptSegment[];
  /** Container only: the extracted mp3, base64. */
  audioBase64?: string;
}

/** Everything a job can end with. */
export type AnyResult = JobResult | TranscribeResult;

/** A pixel size: a whole number from 1 to 32768. */
export const validPixels = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 32768;

/** The exact callback body (the signature covers these bytes). Key order: jobId, kind, ok, then the rest. */
export function callbackBody(job: Pick<Job, "jobId" | "kind">, result: AnyResult): string {
  if (!result.ok) return JSON.stringify({ jobId: job.jobId, kind: job.kind, ok: false, error: result.error });
  if ("hasAudio" in result) {
    return JSON.stringify({
      jobId: job.jobId, kind: job.kind, ok: true, seconds: result.seconds, hasAudio: result.hasAudio, meanDb: result.meanDb, maxDb: result.maxDb,
      text: result.text ?? "", segments: result.segments ?? [], computeSeconds: result.computeSeconds,
    });
  }
  const base = {
    jobId: job.jobId, kind: job.kind, ok: true,
    seconds: result.seconds, sizeBytes: result.sizeBytes, width: result.width, height: result.height, computeSeconds: result.computeSeconds,
  };
  // The app reads these to tell a worker that applied them from an old one that ignored the fields.
  if (job.kind !== "render") return JSON.stringify(base);
  const text = result.text === true;
  const captions = result.captions === true;
  return JSON.stringify({
    ...base, text, voice: result.voice === true, captions,
    textSizePct: text && finite(result.textSizePct) ? result.textSizePct : null, textColor: text && typeof result.textColor === "string" ? result.textColor : null,
    textWidthPct: text && finite(result.textWidthPct) ? result.textWidthPct : null, captionsWidthPct: captions && finite(result.captionsWidthPct) ? result.captionsWidthPct : null,
    // Only when the job used them, so a render without them has exactly the body it always had.
    ...(finite(result.bedSizeBytes) ? { bedSizeBytes: result.bedSizeBytes } : {}),
    ...(result.luts === true ? { luts: true } : {}),
    ...(cleanReport(result.report) ? { report: cleanReport(result.report) } : {}),
  });
}

/** A message safe to send back: no links, at most 200 characters. */
export const safeMessage = (text: string): string => text.replace(/[a-z][a-z0-9+.-]*:\/\/\S*[^\s:,.]/gi, "[link]").trim().slice(0, 200);

// ---- time limits and retries ---------------------------------------------------------------------------------

/** One whole job, from the container's first byte read to the last byte written: 25 minutes. */
export const JOB_TIMEOUT_MS = 25 * 60_000;
/** Times a job is submitted when the container itself fails or loses it (not when a clip is bad). */
export const MAX_RUN_ATTEMPTS = 2;
/** The whole start of a container (start, idle timeout, health check) must finish within 150 s, or the start counts as failed. */
export const START_TIMEOUT_MS = 150_000;
/** Failed starts a job rides out before giving up; they do not use up MAX_RUN_ATTEMPTS (a slow image rollout can take 15 to 20 minutes). */
export const MAX_START_WAITS = 6;
/** Wait between two start tries: 6 waits of 30 s plus 7 tries of at most 150 s stay inside the app's 30-minute render timeout. */
export const START_WAIT_MS = 30_000;
/** One alarm step may not run longer than this (a little above its own 3-minute budget); the runner logs it and moves on. */
export const STEP_LIMIT_MS = 200_000;
/** Times the callback is tried while the app answers 5xx or cannot be reached. */
export const MAX_CALLBACK_ATTEMPTS = 6;

/** Rejects with `onTimeout()` when `work` has not settled after `ms`. The timer is cleared either way, and a late result or rejection of `work` is ignored. */
export function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Wait before try number `attempt + 1`: 2 s, 4 s, 8 s ... capped at 5 minutes. */
export const retryDelayMs = (attempt: number): number => Math.min(5 * 60_000, 2000 * 2 ** Math.max(0, attempt - 1));

/** Which of the `size` runners takes a job: a stable hash of the job id, so a resent job lands on the same runner. */
export function runnerName(jobId: string, size: number): string {
  const n = Math.max(1, Math.floor(size) || 1);
  let h = 2166136261;
  for (let i = 0; i < jobId.length; i++) h = Math.imul(h ^ jobId.charCodeAt(i), 16777619) >>> 0;
  return `runner-${h % n}`;
}

export const INSTANCE_TYPES = ["lite", "standard-1", "standard-2", "standard-3", "standard-4"] as const;
export type InstanceType = (typeof INSTANCE_TYPES)[number];

/** The instance type from the Worker's RENDER_INSTANCE var; anything unknown is standard-4 (4 vCPU, 12 GiB). */
export const instanceType = (value: string | undefined): InstanceType => (INSTANCE_TYPES as readonly string[]).includes(value?.trim() ?? "") ? (value!.trim() as InstanceType) : "standard-4";

/** The pool size from the Worker's RENDER_POOL_SIZE var: 1 to 32, default 2 (each runner is a 4 vCPU container). */
export const poolSize = (value: string | undefined): number => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 32 ? n : 2;
};
