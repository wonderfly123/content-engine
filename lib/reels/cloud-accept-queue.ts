/**
 * The second half of an Accept queued on a clip edit render (lib/reels/accept-queue.ts): when that render has landed
 * (lib/reels/cloud-render.ts applyRenderResult), the render callback calls startQueuedAccept, which starts the accept
 * render with what the reviewer chose, the same render acceptCloudCut starts (lib/reels/cloud-accept.ts): the opening
 * text (timed to fit the new video), the checked recording and the cut's captions worked out for the landed clips. It
 * carries `accept`, so the cut reaches Final review when it lands.
 *
 * If it cannot start (a clip left the library, the render service refused, the cut changed), the queue is dropped and the
 * reason recorded as the cut's render error: the cut is back in Review and edit with the reviewer's choices kept, to
 * accept again. Errors never reach the container: its callback was already applied.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { brandTextPalette } from "./brand-text-color";
import { resolveCaptions } from "./captions";
import { totalSeconds } from "./clips";
import { renderOriginals } from "./cloud-accept";
import { liveRender, queuedAccept, sameClips, toClip } from "./cloud-clips";
import { startRender } from "./cloud-render";
import { clampHookSeconds } from "./hook-placement";
import { updateUploadedCut, type ReelCutRow } from "./stores/cloud";
import { inFirstReview } from "./stores/refusals";
import type { CutScope, QueuedAccept, UploadedCut } from "./stores/types";

const CHANGED = "The cut changed before your accept could be finished. Press Accept again.";

/**
 * The cut after a queued accept could not start: the queue gone and the reason shown as its render error. `taken`: the
 * queue was already taken off the cut by a render the service then refused; otherwise only that same queue is dropped.
 */
export function dropQueue(cut: UploadedCut, q: Pick<QueuedAccept, "afterJob">, error: string, now: Date, taken = false): void {
  if (!cut.clips || liveRender(cut, now)) return;
  if (!taken && cut.clips.queuedAccept?.afterJob !== q.afterJob) return;
  const { queuedAccept: _queued, ...clips } = cut.clips;
  cut.clips = { ...clips, lastRender: { at: now.toISOString(), jobId: q.afterJob, ok: false, computeSeconds: null, error: error.slice(0, 300) } };
}

/**
 * Starts the accept render queued on the row (read after its clip render landed). Does nothing when no queue counts.
 * Never throws: a failure is recorded on the cut.
 */
export async function startQueuedAccept(row: ReelCutRow): Promise<void> {
  const q = queuedAccept(row.cut, new Date());
  if (!q?.landedAt || !row.cut.clips?.list.length) return;
  const scope: CutScope = { workspaceId: row.workspaceId, brandId: row.brandId, slug: q.slug };
  const list = row.cut.clips.list;
  let taken = false;
  try {
    const palette = await brandTextPalette(scope.brandId, scope.slug);
    const captions = resolveCaptions(row.cut.captions, list, palette);
    const text = q.text ? { ...q.text, seconds: clampHookSeconds(q.text.seconds, totalSeconds(list.map(toClip))) } : null;
    await startRender(scope, row.id, {
      row,
      list,
      originals: await renderOriginals(scope, list),
      text,
      voice: q.voice,
      captions,
      accept: true,
      by: q.by,
      change: (c, at) => {
        const now = queuedAccept(c, at);
        if (!now || now.afterJob !== q.afterJob || !now.landedAt) throw new Error(CHANGED);
        if (!inFirstReview(c.stage) || c.changesRequested) throw new Error(CHANGED);
        if (!sameClips(c.clips!.list, list) || c.preview !== row.cut.preview) throw new Error(CHANGED);
        if (q.voice && c.clips?.voiceUpload?.key !== q.voice.key) throw new Error("A newer recording was started. Accept again.");
        const { voiceUpload: _taken, queuedAccept: _started, ...clips } = c.clips!;
        c.clips = clips;
        taken = true;
      },
    }, false, q.origin);
  } catch (err) {
    const error = (err as Error).message || "Your accept could not be finished.";
    await updateUploadedCut(scope, row.id, (c) => dropQueue(c, q, error, new Date(), taken)).catch(() => undefined);
  }
}

/** After a render callback landed a clip edit with an accept queued on it (`queued`, the row id): starts that accept render. */
export async function startQueuedAcceptFor(rowId: string): Promise<void> {
  const [row] = await db.select().from(schema.reelCuts).where(and(eq(schema.reelCuts.id, rowId), eq(schema.reelCuts.status, "ready"))).limit(1);
  if (row) await startQueuedAccept(row);
}
