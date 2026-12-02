/**
 * Where a video's tagging pictures come from, and who tags it. Pure decision, so it is tested without a browser,
 * ffmpeg or Modal.
 *
 *   1. the browser made the contact sheet and thumbnail and put them in R2 (the normal case)     -> tag now
 *   2. no sheet, a local ffmpeg is available (not on Vercel)                                       -> build them with ffmpeg, then tag
 *   3. no sheet, no ffmpeg, and TAGGING_USE_MODAL=1 with MODAL_FRAMES_URL set                      -> the Modal frames worker
 *   4. otherwise                                                                                   -> no frames can be made
 */
export type FramesRoute = "tag_now" | "ffmpeg" | "modal" | "none";

export interface FramesFacts {
  haveSheet: boolean;
  /** Running on Vercel (no ffmpeg binary there). */
  onVercel: boolean;
  /** A working local ffmpeg and ffprobe. */
  ffmpeg: boolean;
  useModal: boolean;
  modalConfigured: boolean;
}

export function decideVideoFrames(f: FramesFacts): FramesRoute {
  if (f.haveSheet) return "tag_now";
  if (f.ffmpeg && !f.onVercel) return "ffmpeg";
  if (f.useModal && f.modalConfigured) return "modal";
  return "none";
}

/** TAGGING_USE_MODAL=1 lets library tagging call the Modal frames worker; anything else (the default) never does. */
export const useModalForTagging = (env: Record<string, string | undefined> = process.env): boolean => env.TAGGING_USE_MODAL?.trim() === "1";

export const NO_FRAMES = "No frames could be made for this video.";
