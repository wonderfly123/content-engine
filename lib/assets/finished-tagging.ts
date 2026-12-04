/**
 * Tagging a finished video that was just filed on approval (lib/assets/finished.ts), the same way a new library asset is
 * tagged: requestDescribe looks for frames wherever this code runs (lib/assets/frames-plan.ts).
 *
 *   CF_FRAMES_URL and CF_FRAMES_SECRET set (https app) -> the Cloudflare frames container builds them, then the AI tags it
 *   a machine with ffmpeg (the local app, scripts)  -> frames are built from the stored file, then the AI tags it
 *   Vercel with TAGGING_USE_MODAL=1 and MODAL_FRAMES_URL -> the Modal frames worker builds them, then the AI tags it
 *   Vercel otherwise                                 -> no frames can be made: the asset is marked failed ("No frames
 *                                                       could be made") and shows under Needs review until it is tagged
 *                                                       again from a machine that can make them
 *
 * It runs after the response (Next's after()), never blocks approving or posting, and never throws. Only a newly filed
 * cut is queued: filing the same cut again (scheduling it after its approval) leaves a person's edits and an earlier
 * tagging alone. No error digest is sent: an approval is not an upload, and Needs review is where it shows.
 */
import { requestDescribe } from "@/lib/media/describe";
import type { FiledFinished } from "./finished";
import { runAfter } from "./library-upload";

/** Resolves when the queued work has finished (a script waits on it; a request ignores it). Resolves at once when nothing is queued. */
export function queueFinishedTagging(filed: FiledFinished | null, origin?: string | null): Promise<void> {
  if (!filed?.created) return Promise.resolve();
  return new Promise<void>((resolve) => {
    try {
      runAfter(async () => {
        try {
          await requestDescribe(filed.assetId, origin);
        } finally {
          resolve();
        }
      });
    } catch (err) {
      console.warn(`[finished] could not queue tagging for ${filed.assetId}: ${(err as Error).name}`);
      resolve();
    }
  });
}
