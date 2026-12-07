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
 *   answers 202 (accepted; a repeated jobId too), 400 (a plain sentence), 401 (wrong secret), 500 (its secret unset)
 *   later: POST callbackUrl, signed (renderSignatureValid below)
 *     { jobId, kind, ok: true, seconds, sizeBytes, width, height, computeSeconds, text?, voice?, captions?, textSizePct?, textColor?,
 *       textWidthPct?, captionsWidthPct? } | { jobId, kind, ok: false, error }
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
  audio: { url: string } | null;
  output: { url: string; contentType: "video/mp4" };
  callbackUrl: string;
  /** Absent or null: no text. */
  text?: RenderJobText | null;
  /** A presigned link to the voice-over recording, played from 0 over the bed. Absent or null: none. */
  voice?: { url: string } | null;
  /** Absent or null: no captions. */
  captions?: RenderJobCaptions | null;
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

export type PostResult = { ok: true } | { ok: false; error: string };

/** Sends one job. Never throws: a refusal or an unreachable container is a plain sentence. */
export async function postRenderJob(target: RenderTarget, job: RenderJob | ProxyJob): Promise<PostResult> {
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
