/**
 * The Cloudflare render container (workers/render): ffmpeg work the app asks for and is told about by a signed
 * callback, the same way as the frames container (lib/media/describe.ts, workers/frames).
 *
 *   POST CF_RENDER_URL, Authorization: Bearer CF_RENDER_SECRET
 *     { kind: "render", jobId, clips: [{ url, in, dur, speed, cropX, sound }], audio: { url } | null, output: { url, contentType }, callbackUrl,
 *       text?: { value, seconds, x, y, sizePct?, color?, widthPct? } | null, voice?: { url } | null,
 *       captions?: { lines: [{ from, to, text }], y, sizePct, color, widthPct? } | null }
 *       -> a 1080x1920 30 fps H.264 mp4 of the clips (a cut's new version, lib/reels/cloud-render.ts), with the opening
 *          text burned in from 0 for `seconds` (centre x, y in percent; size in percent of the width, #RRGGBB colour, both
 *          sent only when not the house look; widthPct, the longest line in percent of the width, only when not 88),
 *          each caption line for its window (seconds of the cut), and the voice-over
 *          played from 0 over the bed
 *     { kind: "proxy", jobId, source: { url }, output: { url, contentType }, callbackUrl }
 *       -> a small web-playable copy of a library video (lib/assets/web-copy.ts)
 *     { kind: "pictures", jobId, height, slides: [{ url, text?: { value, x, y, sizePct, widthPct, color }, crop?: { zoom, x, y }, picture?: { width, height }, output: { url, contentType: "image/jpeg" } }], callbackUrl }
 *       -> each clean slide 1080 wide by `height` (1350 for 4:5, 1920 for a photo Story), zoomed by `crop` when it has one (zoom 1..3 on the point x, y
 *          of the picture, 0..1) and with its text burned in, laid out as the video's opening text is (centre x, y in percent of
 *          the picture), a JPEG at q 2 with no metadata (lib/reels/picture-render.ts). A slide has `text`, `crop` or both.
 *          `picture` (the clean picture's size, sent with a `crop`) marks a whole picture of another shape: the crop is cut
 *          from the whole picture (lib/reels/slide-frame.ts cropRect with the frame's shape) instead of its centre.
 *     { kind: "prepare", jobId, width: 1080, height, source: { url }, focus: { x, y }, whole?: true, output: { url, contentType: "image/jpeg" }, callbackUrl }
 *       -> a picture the reviewer added (JPEG, PNG, HEIC or WebP) made into a clean slide: upright, filling 1080 x `height`,
 *          cropped around the focus (0 to 1), a JPEG at q 2 with no metadata (lib/reels/slide-pictures-server.ts). With
 *          `whole` it is kept whole, scaled to cover 1080 x `height` (no side over 4096): an older service crops anyway and
 *          answers exactly 1080 x `height`.
 *     Builder jobs (lib/builder/cloud-jobs.ts) carry `owner` (the brand id) and no callbackUrl: nothing is called back,
 *     the result is polled with getRenderJob (GET <url>/jobs/<jobId>?owner=). A render then may also take audio.in /
 *     gainDb / fadeOut, a per-clip lut, a `bedOutput` (the cut's sound bed) and a `report` (black/freeze/loudness and
 *     contact sheets); { kind: "transcribe", jobId, owner, source: { url, in?, dur? } } answers the spoken words.
 *   answers 202 (accepted; a repeated jobId too), 400 (a plain sentence), 401 (wrong secret), 500 (its secret unset)
 *   later: POST callbackUrl, signed (renderSignatureValid below)
 *     { jobId, kind, ok: true, seconds, sizeBytes, width, height, computeSeconds, text?, voice?, captions?, textSizePct?, textColor?,
 *       textWidthPct?, captionsWidthPct? } | { jobId, kind, ok: false, error }
 *     pictures: { jobId, kind: "pictures", ok: true, pictures: [{ sizeBytes, width, height, cropped?, fitted? }], computeSeconds } (in slide order; `cropped`
 *       true for a slide that had a `crop`, `fitted` for one that had a `picture`: an older service drops them, so a zoomed
 *       or fitted slide without its flag counts as failed) | the same failure
 *     prepare: the same with kind "prepare" and exactly one picture
 *     `text` / `voice` / `captions` (booleans) say whether each was applied, `textSizePct` / `textColor` what the text
 *     was burned with, and `textWidthPct` / `captionsWidthPct` the line width each was wrapped to. A container older than those fields drops them and answers without them, so a render that asked
 *     for any of them counts as failed unless it is confirmed (lib/reels/cloud-render.ts notConfirmed).
 *
 * Every link handed to the container is presigned here for LINK_SECONDS and never stored. Storage keys are derived
 * from the rows; the callback only names a job. With CF_RENDER_URL or CF_RENDER_SECRET unset, everything that needs
 * the container answers RENDER_NOT_SET_UP instead of failing obscurely.
 */
import { createHmac } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { appUrl } from "@/lib/conversations/texting";
import { isValidWorkerSignature } from "@/lib/media/worker-signature";

type Env = Record<string, string | undefined>;

export const RENDER_CALLBACK_PATH = "/api/media/render";
/** Presigned links outlive a 25-minute job with room to spare. */
export const RENDER_LINK_SECONDS = 60 * 60;
const REQUEST_TIMEOUT_MS = 20_000;
/** Callbacks are small JSON documents; anything bigger is not one. */
const MAX_CALLBACK_CHARS = 16 * 1024;

export const RENDER_NOT_SET_UP = "Cloud rendering is not set up on this app yet, so this cannot be done here.";

export interface RenderTarget {
  url: string;
  secret: string;
}

/** CF_RENDER_URL (https) and CF_RENDER_SECRET, or null while either is unset. */
export function renderTarget(env: Env = process.env): RenderTarget | null {
  const url = env.CF_RENDER_URL?.trim();
  const secret = env.CF_RENDER_SECRET?.trim();
  return url && secret && url.startsWith("https://") ? { url, secret } : null;
}

/**
 * The service builder jobs (lib/builder) go to: its own copy of workers/render (deployed as nekter-render-builder) when
 * CF_BUILDER_RENDER_URL and CF_BUILDER_RENDER_SECRET are both set, so builders never queue behind or change the
 * worker the app's Accept uses; otherwise the app's own (renderTarget).
 */
export function builderRenderTarget(env: Env = process.env): RenderTarget | null {
  const url = env.CF_BUILDER_RENDER_URL?.trim();
  const secret = env.CF_BUILDER_RENDER_SECRET?.trim();
  if (url && secret && url.startsWith("https://")) return { url, secret };
  return renderTarget(env);
}

/** The callback address, or null when it is not https (a container cannot call back to http://localhost). */
export function renderCallbackUrl(origin?: string | null, env: Env = process.env): string | null {
  const url = `${appUrl(origin, env)}${RENDER_CALLBACK_PATH}`;
  return url.startsWith("https://") ? url : null;
}

/** The key callbacks are signed with: the same CF_RENDER_SECRET as the bearer token (as the frames container does). */
export function renderCallbackSecret(env: Env = process.env): string | null {
  return env.CF_RENDER_SECRET?.trim() || null;
}

// ---- The job bodies --------------------------------------------------------------------------------------------

export interface RenderJobClip {
  url: string;
  in: number;
  dur: number;
  speed: number;
  cropX: number | null;
  sound: boolean;
  /** A presigned GET of a .cube grade, applied to this shot after the HDR tonemap and before scale/crop (builder jobs). */
  lut?: { url: string };
  /** Builder jobs: presigned GET and PUT of this shot's clean graded segment in the shot cache (lib/builder/shot-cache.ts). */
  cache?: { get: string; put: string };
}

/** What `owner` may be on a builder job (the worker's rule; the app sends the brand id). */
export const RENDER_OWNER = /^[A-Za-z0-9_-]{1,80}$/;

/** One contact sheet of a builder render's report: frames at `times` (seconds of the cut), `columns` wide, PUT as a JPEG. */
export interface RenderReportSheet {
  url: string;
  times: number[];
  columns: number;
}

/**
 * Opening text to burn in: 1 to 120 characters (may hold line breaks), shown from 0 for 0.5 to 10 s, centred at x 10..90,
 * y 5..95 percent. `sizePct` (3 to 14, percent of the width) and `color` (#RRGGBB) only when not the house look.
 */
export interface RenderJobText {
  value: string;
  seconds: number;
  x: number;
  y: number;
  sizePct?: number;
  color?: string;
  /** 30 to 95, percent of the width: the longest line. Only when not 88. */
  widthPct?: number;
}

/** Captions to burn in: each line's words and window in seconds of the cut, centred across the frame at y percent. */
export interface RenderJobCaptions {
  lines: Array<{ from: number; to: number; text: string }>;
  y: number;
  sizePct: number;
  color: string;
  /** 30 to 95, percent of the width. Only when not 88. */
  widthPct?: number;
}

export interface RenderJob {
  kind: "render";
  jobId: string;
  clips: RenderJobClip[];
  /** `in`: seconds into the bed file where the cut starts (default 0), `gainDb` -30..6, `fadeOut` 0..5 seconds (builder jobs). */
  audio: { url: string; in?: number; gainDb?: number; fadeOut?: number } | null;
  output: { url: string; contentType: "video/mp4" };
  /** Absent only on a builder job (with `owner`): the result is polled instead. */
  callbackUrl?: string;
  /** Builder jobs: the brand id. The result can be read only with the same owner. */
  owner?: string;
  /** Builder jobs: where to PUT the cut's sound bed as used (music after in/gain/fade, plus the voice-over, no clip sound). */
  bedOutput?: { url: string; contentType: "audio/mp4" };
  /** Builder jobs: black/freeze/loudness checks and contact sheets of the finished video. */
  report?: { sheets: RenderReportSheet[] };
  /** Absent or null: no text. */
  text?: RenderJobText | null;
  /** A presigned link to the voice-over recording, played from 0 over the bed. Absent or null: none. */
  voice?: { url: string } | null;
  /** Absent or null: no captions. */
  captions?: RenderJobCaptions | null;
  /** Builder jobs: the shot cache's version the `clips[].cache` keys were made with (lib/builder/shot-cache.ts). */
  cacheVersion?: number;
}

/** What a render that asked for text or a voice-over says when the container did not confirm it applied them. */
export const RENDER_NEEDS_NEW_VERSION = "The render service needs its new version before it can add opening text or a voice-over.";
/** The same for captions, the opening text's size and colour, or a text box's width (a container from before those burns the text in the house look). */
export const RENDER_NEEDS_NEWER_VERSION = "The render service needs its new version before it can add captions or change the size, colour or width of the text.";

export interface ProxyJob {
  kind: "proxy";
  jobId: string;
  source: { url: string };
  output: { url: string; contentType: "video/mp4" };
  callbackUrl: string;
}

/** A transcription of audio from a presigned link (builder jobs): the words with their times, relative to `in`. */
export interface TranscribeJob {
  kind: "transcribe";
  jobId: string;
  owner: string;
  source: { url: string; in?: number; dur?: number };
  language?: string;
  callbackUrl?: string;
}

/** A picture piece's text, burned into copies of its clean slides (lib/reels/picture-render.ts). */
export interface PicturesJob {
  kind: "pictures";
  jobId: string;
  /** Output height in pixels; the width is always 1080 (1350 for a 4:5 slide). */
  height: number;
  slides: Array<{
    url: string;
    /** As the opening text: 1 to 120 characters (line breaks allowed), centre x 10..90 and y 5..95 percent, size 3..14, width 30..95, #RRGGBB. Absent for a zoom-only slide. */
    text?: { value: string; x: number; y: number; sizePct: number; widthPct: number; color: string };
    /** Zoom 1..3 on the clean picture, centred on (x, y) of it (0..1), applied before the text (lib/reels/slide-frame.ts cropRect). A slide needs `text`, `crop` or both. */
    crop?: { zoom: number; x: number; y: number };
    /** The clean picture's size when it is not the frame's shape: the crop is cut from the whole picture. Sent with `crop`. */
    picture?: { width: number; height: number };
    output: { url: string; contentType: "image/jpeg" };
  }>;
  callbackUrl: string;
}

/** A picture the reviewer added to a carousel, made into a clean slide (lib/reels/slide-pictures-server.ts). */
export interface PrepareJob {
  kind: "prepare";
  jobId: string;
  /** Always 1080 wide; the height is the carousel's own (1350 for 4:5). */
  width: number;
  height: number;
  /** The picture as uploaded (JPEG, PNG, HEIC/HEIF or WebP) or a library original. */
  source: { url: string };
  /** The point kept in view when it is cropped, 0 to 1 across and down. */
  focus: { x: number; y: number };
  /** Keep the whole picture, scaled to cover the frame (an older service ignores it and crops around `focus`). */
  whole?: true;
  output: { url: string; contentType: "image/jpeg" };
  callbackUrl: string;
}

/**
 * Whether the render service refused a job because it is a version from before that job's kind existed: it then says the
 * kind is unknown, or (checking the video output a render or proxy has first) that "output" needs a video/mp4.
 */
export const refusedAsOldService = (error: string): boolean => /"kind" must be|"output" needs an https "url" and "contentType" video\/mp4/.test(error);

export type PostResult = { ok: true } | { ok: false; error: string };

/** Sends one job. Never throws: a refusal or an unreachable container is a plain sentence. */
export async function postRenderJob(target: RenderTarget, job: RenderJob | ProxyJob | TranscribeJob | PicturesJob | PrepareJob): Promise<PostResult> {
  try {
    const res = await fetch(target.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${target.secret}` },
      body: JSON.stringify(job),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 202 || res.status === 200) return { ok: true };
    if (res.status === 400) {
      const text = (await res.text().catch(() => "")).trim().slice(0, 300);
      return { ok: false, error: text ? `The render service refused the job: ${text}` : "The render service refused the job." };
    }
    if (res.status === 401) return { ok: false, error: "The render service did not accept this app's key." };
    return { ok: false, error: `The render service did not take the job (HTTP ${res.status}). Try again in a moment.` };
  } catch (err) {
    return { ok: false, error: `The render service could not be reached (${(err as Error).name}). Try again in a moment.` };
  }
}

// ---- Polling a builder job -------------------------------------------------------------------------------------

const span = z.object({ from: z.number(), to: z.number() });
const renderReportSchema = z.object({
  black: z.array(span).default([]),
  freeze: z.array(span).default([]),
  lufs: z.number().nullable().default(null),
  truePeak: z.number().nullable().default(null),
  sheets: z.number().int().nonnegative().default(0),
});
export type RenderReport = z.infer<typeof renderReportSchema>;

/** Seconds a builder render spent in each phase, and where its shots came from (workers/render src/shot-cache.ts). */
const renderPhasesSchema = z.object({ probe: z.number(), shots: z.number(), assemble: z.number(), upload: z.number(), report: z.number() });
export type RenderPhases = z.infer<typeof renderPhasesSchema>;
const shotCountsSchema = z.object({ cached: z.number().int().nonnegative(), graded: z.number().int().nonnegative(), helpers: z.number().int().nonnegative().optional() });
export type ShotCounts = z.infer<typeof shotCountsSchema>;

const transcriptWordSchema = z.object({ word: z.string(), from: z.number(), to: z.number() });
const transcriptSegmentSchema = z.object({ from: z.number(), to: z.number(), text: z.string(), words: z.array(transcriptWordSchema).default([]) });
export type TranscriptSegment = z.infer<typeof transcriptSegmentSchema>;

/** What a builder job concluded with, as the worker stores it (`result`). */
export const builderResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    seconds: z.number().nonnegative(),
    hasAudio: z.boolean().optional(),
    meanDb: z.number().nullable().optional(),
    maxDb: z.number().nullable().optional(),
    text: z.string(),
    segments: z.array(transcriptSegmentSchema),
    computeSeconds: z.number().nonnegative().nullable().optional(),
  }),
  z.object({
    ok: z.literal(true),
    seconds: z.number().positive(),
    sizeBytes: z.number().int().positive(),
    width: z.number().int().positive().nullable().optional(),
    height: z.number().int().positive().nullable().optional(),
    computeSeconds: z.number().nonnegative().nullable().optional(),
    bedSizeBytes: z.number().int().positive().nullable().optional(),
    luts: z.boolean().optional(),
    text: z.boolean().optional(),
    voice: z.boolean().optional(),
    captions: z.boolean().optional(),
    textSizePct: z.number().finite().nullable().optional(),
    textColor: z.string().max(16).nullable().optional(),
    textWidthPct: z.number().finite().nullable().optional(),
    captionsWidthPct: z.number().finite().nullable().optional(),
    report: renderReportSchema.nullable().optional(),
    phases: renderPhasesSchema.nullable().optional().catch(null),
    shots: shotCountsSchema.nullable().optional().catch(null),
  }),
  z.object({ ok: z.literal(false), error: z.string().max(2000).nullable().optional(), computeSeconds: z.number().nonnegative().nullable().optional() }),
]);
export type BuilderResult = z.infer<typeof builderResultSchema>;

export type BuilderJobState =
  | { status: "queued" | "running" }
  | { status: "done"; result: BuilderResult }
  | { status: "not_found"; error: string }
  | { status: "error"; error: string };

const stateSchema = z.object({ state: z.enum(["queued", "running", "done"]), result: z.unknown().optional() });

/**
 * The state of a builder job: GET <url>/jobs/<jobId>?owner=<owner> with the bearer. Never throws: an unknown, expired or
 * someone else's job is `not_found`, anything else that goes wrong is `error` with a plain sentence.
 */
export async function getRenderJob(target: RenderTarget, jobId: string, owner: string): Promise<BuilderJobState> {
  if (!RENDER_OWNER.test(owner) || !/^[0-9a-f-]{36}$/i.test(jobId)) return { status: "not_found", error: "No cloud job with that id was found for this brand." };
  try {
    const res = await fetch(`${target.url.replace(/\/+$/, "")}/jobs/${jobId}?owner=${encodeURIComponent(owner)}`, {
      headers: { authorization: `Bearer ${target.secret}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 404) return { status: "not_found", error: "No cloud job with that id was found for this brand. Results are kept for 24 hours; start the job again if it is older." };
    if (res.status === 401) return { status: "error", error: "The render service did not accept this app's key." };
    if (!res.ok) return { status: "error", error: `The render service did not answer (HTTP ${res.status}). Try again in a moment.` };
    const state = stateSchema.safeParse(await res.json().catch(() => null));
    if (!state.success) return { status: "error", error: "The render service answered in a form this app does not understand." };
    if (state.data.state !== "done") return { status: state.data.state };
    const result = builderResultSchema.safeParse(state.data.result);
    if (!result.success) return { status: "error", error: "The render service finished the job but its result was not in a form this app understands." };
    return { status: "done", result: result.data };
  } catch (err) {
    return { status: "error", error: `The render service could not be reached (${(err as Error).name}). Try again in a moment.` };
  }
}

// ---- The callback ----------------------------------------------------------------------------------------------

export const renderCallbackSchema = z.discriminatedUnion("ok", [
  z.object({
    jobId: z.string().uuid(),
    kind: z.enum(["render", "proxy"]),
    ok: z.literal(true),
    seconds: z.number().positive().max(24 * 60 * 60),
    sizeBytes: z.number().int().positive(),
    width: z.number().int().positive().nullable().optional(),
    height: z.number().int().positive().nullable().optional(),
    computeSeconds: z.number().nonnegative().nullable().optional(),
    /** Whether the opening text / the voice-over / the captions the job asked for were applied (absent from older containers). */
    text: z.boolean().optional(),
    voice: z.boolean().optional(),
    captions: z.boolean().optional(),
    /** The size and colour the opening text was burned with (absent from older containers, null without text). */
    textSizePct: z.number().finite().nullable().optional(),
    textColor: z.string().max(16).nullable().optional(),
    /** The line width the opening text and the captions were wrapped to (absent from older containers, null without each). */
    textWidthPct: z.number().finite().nullable().optional(),
    captionsWidthPct: z.number().finite().nullable().optional(),
  }),
  z.object({
    jobId: z.string().uuid(),
    kind: z.enum(["render", "proxy"]),
    ok: z.literal(false),
    error: z.string().max(2000).nullable().optional(),
    computeSeconds: z.number().nonnegative().nullable().optional(),
  }),
]);
export type RenderCallback = z.infer<typeof renderCallbackSchema>;

/** The answer to a `pictures` job: each burned picture's size and pixels, in the job's slide order. */
export const picturesCallbackSchema = z.discriminatedUnion("ok", [
  z.object({
    jobId: z.string().uuid(),
    kind: z.literal("pictures"),
    ok: z.literal(true),
    // `cropped`: the picture was zoomed as asked (a service from before the zoom answers without it); `fitted`: cut from the whole picture (likewise).
    pictures: z.array(z.object({ sizeBytes: z.number().int().positive(), width: z.number().int().positive(), height: z.number().int().positive(), cropped: z.boolean().optional(), fitted: z.boolean().optional() })).min(1).max(10),
    computeSeconds: z.number().nonnegative().nullable().optional(),
  }),
  z.object({
    jobId: z.string().uuid(),
    kind: z.literal("pictures"),
    ok: z.literal(false),
    error: z.string().max(2000).nullable().optional(),
    computeSeconds: z.number().nonnegative().nullable().optional(),
  }),
]);
export type PicturesCallback = z.infer<typeof picturesCallbackSchema>;

/** The answer to a `prepare` job: the one clean slide's size and pixels. */
export const prepareCallbackSchema = z.discriminatedUnion("ok", [
  z.object({
    jobId: z.string().uuid(),
    kind: z.literal("prepare"),
    ok: z.literal(true),
    pictures: z.array(z.object({ sizeBytes: z.number().int().positive(), width: z.number().int().positive(), height: z.number().int().positive() })).length(1),
    computeSeconds: z.number().nonnegative().nullable().optional(),
  }),
  z.object({
    jobId: z.string().uuid(),
    kind: z.literal("prepare"),
    ok: z.literal(false),
    error: z.string().max(2000).nullable().optional(),
    computeSeconds: z.number().nonnegative().nullable().optional(),
  }),
]);
export type PrepareCallback = z.infer<typeof prepareCallbackSchema>;

/** The header the container signs with. */
export const RENDER_SIGNATURE_HEADER = "x-nekter-signature";

/** Hex HMAC-SHA256 of the raw body: what the container sends in RENDER_SIGNATURE_HEADER. */
export const signRenderBody = (secret: string, rawBody: string): string => createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");

/**
 * The one place that says how a callback proves itself: which header carries the signature and what was signed
 * (X-Nekter-Signature = hex HMAC-SHA256(raw body, CF_RENDER_SECRET), the frames container's scheme, confirmed by
 * workers/render). If the render container ever signs differently, this function is the only thing to change.
 */
export function renderSignatureValid(rawBody: string, headers: Pick<Headers, "get">, secret: string): boolean {
  return isValidWorkerSignature(secret, rawBody, headers.get(RENDER_SIGNATURE_HEADER));
}

type CallbackHandler = (req: NextRequest, body: unknown) => Promise<Response>;

/** Refuses with 403, before any database work, unless the body carries a valid signature (and always while no secret is set). */
export function withRenderSignature(handler: CallbackHandler, secret: () => string | null = () => renderCallbackSecret()): (req: NextRequest) => Promise<Response> {
  return async (req: NextRequest) => {
    const key = secret();
    if (!key) return new Response("Cloud rendering is not switched on.", { status: 403 });
    let raw: string;
    try {
      raw = await req.text();
    } catch {
      return new Response("Invalid request.", { status: 403 });
    }
    if (raw.length > MAX_CALLBACK_CHARS || !renderSignatureValid(raw, req.headers, key)) return new Response("Invalid signature.", { status: 403 });
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return new Response("Invalid JSON.", { status: 400 });
    }
    return handler(req, body);
  };
}
