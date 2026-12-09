/**
 * Pure rules for an Accept that waits on a clip edit render (`clips.queuedAccept`, lib/reels/stores/types.ts QueuedAccept).
 *
 * Accept never waits for a running clip edit render. When that render already carries what the reviewer chose, the render
 * itself is marked `accept` (lib/reels/cloud-accept.ts acceptDuringRender). When it does not, the accept is queued on the
 * cut against that render's job: when the render lands (lib/reels/cloud-clips.ts landRender) the queue is stamped
 * `landedAt`, and the render callback starts the accept render straight away (lib/reels/cloud-accept-queue.ts). That
 * render carries `accept`, so the cut reaches Final review when it lands.
 *
 * A queue counts while its render is in flight, or for a few minutes after that render landed (the accept render is
 * being started). One whose render failed, timed out or was replaced is gone: the cut is back in Review and edit with the
 * render error, and the reviewer's choices (kept on the cut when he accepted) are there to accept again.
 *
 * An accepted cut that is being finished (`finishing` on the view) leaves Review and edit at once and shows in Final
 * review as a tile that cannot be opened until the video lands (lib/reels/review-lists.ts).
 */
import type { CloudRender, QueuedAccept } from "./stores/types";

/** How long after its clip render landed a queued accept still counts, while the accept render is being started. */
export const QUEUE_START_MS = 5 * 60 * 1000;

export const ACCEPT_NOT_FINISHED = "Your accept could not be finished. Press Accept again.";

/**
 * The queued accept that still counts, or null: its clip render (`live`, the render in flight that still counts) is the
 * one it waits for, or that render landed less than QUEUE_START_MS ago and nothing else is rendering.
 */
export function pendingQueue(q: QueuedAccept | null | undefined, live: CloudRender | null, now: Date): QueuedAccept | null {
  if (!q) return null;
  if (live) return live.jobId === q.afterJob && !live.accept && !q.landedAt ? q : null;
  if (!q.landedAt) return null;
  const at = Date.parse(q.landedAt);
  return Number.isFinite(at) && now.getTime() - at >= 0 && now.getTime() - at < QUEUE_START_MS ? q : null;
}

/** A queue whose render landed but whose accept render never started in time: the cut shows this error. */
export function queueStalled(q: QueuedAccept | null | undefined, live: CloudRender | null, now: Date): boolean {
  return Boolean(q?.landedAt) && !live && !pendingQueue(q, live, now);
}

/** The queue after the clip render `jobId` landed: stamped, when it waits for that render; otherwise null (dropped). */
export function landedQueue(q: QueuedAccept | null | undefined, jobId: string, now: Date): QueuedAccept | null {
  if (!q || q.afterJob !== jobId || q.landedAt) return null;
  return { ...q, landedAt: now.toISOString() };
}

/** Whether a cut is accepted and being finished: its render in flight was accepted, or an accept is queued on it. */
export function finishing(live: CloudRender | null, q: QueuedAccept | null | undefined, now: Date): boolean {
  return Boolean(live?.accept) || Boolean(pendingQueue(q, live, now));
}
