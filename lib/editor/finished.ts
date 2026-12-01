/**
 * Filing an approved cloud-editor cut in the asset library as a finished video (lib/assets/finished.ts).
 * Called when the owner approves the cut (approveLatestDone) and again, harmlessly, when it is scheduled
 * (scheduleEditorCut, which posts that same asset). A newly filed cut is queued for AI tagging (on Vercel there is no ffmpeg,
 * so it shows under Needs review unless the Modal frames worker is on; lib/assets/finished-tagging.ts). Never throws: a filing
 * or tagging problem must not stop approval or posting.
 */
import { fileFinishedVideoSafe, type FiledFinished } from "@/lib/assets/finished";
import { queueFinishedTagging } from "@/lib/assets/finished-tagging";
import { R2_URI_PREFIX } from "@/lib/storage/r2";
import type { EditorCut } from "./manifest";
import type { EditorJobRow } from "./jobs";

const firstLine = (s: string): string => s.split("\n").find((l) => l.trim())?.trim() ?? "";

export const cloudCutKey = (jobId: string, cutId: string): string => `cloud:${jobId}:${cutId}`;

/** The cut's title, else its first caption line, else a plain name. */
export const cutTitle = (cut: Pick<EditorCut, "title" | "caption">): string => cut.title.trim() || firstLine(cut.caption) || "Finished video";

export async function fileApprovedCut(
  job: Pick<EditorJobRow, "id" | "brandId" | "workspaceId" | "conversationId" | "manifest">,
  cutId?: string,
  opts: { brandId?: string | null; title?: string; draftId?: string } = {},
): Promise<FiledFinished | null> {
  try {
    const cuts = job.manifest?.cuts ?? [];
    // The thread's current cut is the first one (lib/editor/approval.ts currentCut).
    const cut = (cutId ? cuts.find((c) => c.id === cutId) : undefined) ?? cuts[0];
    const brandId = opts.brandId ?? job.brandId;
    if (!cut || !brandId) return null;
    const filed = await fileFinishedVideoSafe({
      brandId,
      workspaceId: job.workspaceId,
      key: cloudCutKey(job.id, cut.id),
      origin: "cloud",
      title: opts.title?.trim() || cutTitle(cut),
      storageUrl: `${R2_URI_PREFIX}${cut.preview.key}`,
      durationSec: cut.seconds,
      conversationId: job.conversationId,
      jobId: job.id,
      cutId: cut.id,
      draftId: opts.draftId,
      sourceMediaIds: [...new Set(cut.edl.map((e) => e.mediaId.toLowerCase()))],
      clipCount: cut.edl.length,
    });
    void queueFinishedTagging(filed);
    return filed;
  } catch (err) {
    console.error(`[finished] could not file job ${job.id}: ${(err as Error).message}`);
    return null;
  }
}
