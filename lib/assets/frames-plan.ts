/**
 * Where a video's tagging pictures come from, and who tags it. Pure decision, so it is tested without a browser,
 * ffmpeg, Cloudflare or Modal.
 *
 *   1. the browser made the contact sheet and thumbnail and put them in R2 (the normal case)     -> tag now
 *   2. no sheet, the Cloudflare frames service is set up (CF_FRAMES_URL and CF_FRAMES_SECRET) and
 *      its callback can reach this app over https                                                -> the container (workers/frames)
 *   3. no sheet, a local ffmpeg is available (not on Vercel)                                       -> build them with ffmpeg, then tag
 *   4. no sheet, no ffmpeg, and TAGGING_USE_MODAL=1 with MODAL_FRAMES_URL set                      -> the Modal frames worker
 *   5. otherwise                                                                                   -> no frames can be made
 *
 * The container and Modal take the same request (lib/media/describe.ts requestDescribe) and call back the same way
 * (app/api/media/frames).
 */
export type FramesRoute = "tag_now" | "cloudflare" | "ffmpeg" | "modal" | "none";

export interface FramesFacts {
  haveSheet: boolean;
  /** Running on Vercel (no ffmpeg binary there). */
  onVercel: boolean;
  /** A working local ffmpeg and ffprobe. */
  ffmpeg: boolean;
  /** CF_FRAMES_URL and CF_FRAMES_SECRET are set. */
  cloudflareConfigured?: boolean;
  /** The callback link is https (a container cannot call back to http://localhost). */
  callbackReachable?: boolean;
  useModal: boolean;
  modalConfigured: boolean;
}

export function decideVideoFrames(f: FramesFacts): FramesRoute {
  if (f.haveSheet) return "tag_now";
  if (f.cloudflareConfigured && f.callbackReachable) return "cloudflare";
  if (f.ffmpeg && !f.onVercel) return "ffmpeg";
  if (f.useModal && f.modalConfigured) return "modal";
  return "none";
}

type Env = Record<string, string | undefined>;

/** TAGGING_USE_MODAL=1 lets library tagging call the Modal frames worker; anything else (the default) never does. */
export const useModalForTagging = (env: Env = process.env): boolean => env.TAGGING_USE_MODAL?.trim() === "1";

/** Where a frames job goes and the bearer secret it carries (the secret also signs the callback). */
export interface FramesTarget {
  url: string;
  secret: string;
}

/** The Cloudflare frames service, when both its link (https) and its secret are set. */
export function cloudflareFramesTarget(env: Env = process.env): FramesTarget | null {
  const url = env.CF_FRAMES_URL?.trim();
  const secret = env.CF_FRAMES_SECRET?.trim();
  return url && secret && url.startsWith("https://") ? { url, secret } : null;
}

/** The Modal frames worker (its secret is the optimizer's, as before). */
export function modalFramesTarget(env: Env = process.env): FramesTarget | null {
  const url = env.MODAL_FRAMES_URL?.trim();
  const secret = env.MODAL_OPTIMIZE_SECRET?.trim();
  return url && secret ? { url, secret } : null;
}

/** The service a remote route sends its job to; null for the routes that make no request. */
export function framesTarget(route: FramesRoute, env: Env = process.env): FramesTarget | null {
  if (route === "cloudflare") return cloudflareFramesTarget(env);
  if (route === "modal") return modalFramesTarget(env);
  return null;
}

/**
 * Whether the browser should make a video's contact sheet at upload. TAGGING_BROWSER_SHEET=0 hands it to the
 * container instead, but only while the container is set up; otherwise the browser keeps making it (the default).
 * The browser's thumbnail is made either way.
 */
export const browserMakesVideoSheet = (env: Env = process.env): boolean => !(env.TAGGING_BROWSER_SHEET?.trim() === "0" && cloudflareFramesTarget(env) !== null);

export const NO_FRAMES = "No frames could be made for this video.";
