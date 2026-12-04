/**
 * --retag: tag the files already in the library again with the current prompt and the brand's tag list, from the
 * tagging picture stored in R2 (nothing is uploaded or downloaded here; Claude fetches a short-lived link).
 * Resumable: an asset tagged by the current prompt and list is skipped, so a run stopped by the cost ceiling
 * continues where it stopped. Never touches picked_at, the event or its facts, or fields edited by hand
 * (lib/assets/retag.ts).
 *
 * Finished videos (source_path "finished/<key>", filed from an approved cut) are tagged here too, from their stored
 * picture, with the same rules. One that has no stored picture yet (a cut approved on Vercel, where no frames can be
 * made) is skipped cleanly and counted under "skipped": the app's "Tag again" (Needs review) builds the frames from the
 * stored video on a machine that has ffmpeg. The importer never reads a finished video's file from disk.
 *
 * --frames=cloud: a video with no stored picture (a finished video, or one whose pictures never came back) is sent to
 * the Cloudflare frames container instead of being skipped, at most --max-files of them; the app tags it on the
 * callback, counted here at its estimate (lib/library-import/cloud-frames.ts).
 */
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { FINISHED_PATH_PREFIX } from "@/lib/assets/finished";
import { embedAsset } from "@/lib/assets/embed";
import { planRetag, retagColumns, tagEventOf, type RetagRow } from "@/lib/assets/retag";
import { tagAsset } from "@/lib/assets/tagging";
import type { TagVocabulary } from "@/lib/assets/tag-vocabulary";
import { db, schema } from "@/lib/db";
import { CostGuard, estimateTagUsd } from "@/lib/library-import/cost-guard";
import type { RetagReport } from "@/lib/library-import/report";
import { frameKey } from "@/lib/media/describe";
import { headObject, presignGet } from "@/lib/storage/r2";
import type { CloudCap } from "@/lib/library-import/cloud-frames";
import { sendToCloud, type Target } from "./run";

const { assets, assetEvents } = schema;

export interface RetagInput {
  target: Target;
  apiKey: string;
  guard: CostGuard;
  vocabulary: TagVocabulary;
  onlyPrefix: string;
  limit: number;
  concurrency: number;
  /** --frames=cloud: videos with no stored picture go to the frames container, at most this many. */
  cloud?: CloudCap;
}

/** The brand's imported assets and finished videos with their event's facts (read only). */
export async function loadRetagRows(brandId: string): Promise<RetagRow[]> {
  const rows = await db
    .select({ asset: assets, event: assetEvents })
    .from(assets)
    .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
    .where(and(eq(assets.brandId, brandId), isNotNull(assets.sourcePath), sql`${assets.source} <> 'imported_from_post'`));
  return rows.map(({ asset: a, event }) => ({
    id: a.id, kind: a.kind, label: a.label, description: a.description, tags: a.tags, usabilityStatus: a.usabilityStatus, usabilityScore: a.usabilityScore,
    aiJson: a.aiJson, sourcePath: a.sourcePath, eventName: event?.name ?? null, eventMonth: event?.month ?? null,
    eventClient: event?.client ?? null, eventType: event?.eventType ?? null, eventNotes: event?.notes ?? null, section: a.section,
  }));
}

const estimate = (rows: readonly RetagRow[]) => rows.reduce((n, r) => n + estimateTagUsd(r.kind === "video" ? "video" : "image"), 0);

export async function retagPlanReport(brandId: string, input: Pick<RetagInput, "vocabulary" | "onlyPrefix" | "limit">): Promise<RetagReport> {
  const plan = planRetag(await loadRetagRows(brandId), input);
  return { selected: plan.todo.length, retagged: 0, failed: 0, skippedCurrent: plan.skipped.current, skippedOther: plan.skipped.not_selected + plan.skipped.no_picture, stoppedByCost: false, notReached: 0, spentUsd: 0, estimatedUsd: estimate(plan.todo), seconds: 0 };
}

export async function runRetag(input: RetagInput): Promise<RetagReport> {
  const started = Date.now();
  const plan = planRetag(await loadRetagRows(input.target.brandId), input);
  const report: RetagReport = { selected: plan.todo.length, retagged: 0, failed: 0, skippedCurrent: plan.skipped.current, skippedOther: plan.skipped.not_selected + plan.skipped.no_picture, stoppedByCost: false, notReached: 0, spentUsd: 0, estimatedUsd: estimate(plan.todo), seconds: 0 };
  let interrupted = false;
  const onSigint = () => {
    interrupted = true;
    console.log("\nStopping after the files in flight finish...");
  };
  process.on("SIGINT", onSigint);
  let next = 0;
  let reached = 0;
  const worker = async () => {
    while (!interrupted && !input.guard.hitCeiling) {
      const row = plan.todo[next++];
      if (!row) return;
      const kind = row.kind === "video" ? "video" : "image";
      const projected = estimateTagUsd(kind);
      if (!input.guard.tryReserve(projected)) return;
      reached++;
      const sheetKey = frameKey(input.target.workspaceId, row.id, "sheet");
      // In the cloud, a video with no stored picture has the container make it; the app tags it on the callback.
      if (input.cloud && kind === "video" && !(await headObject(sheetKey))) {
        let queued = false;
        if (input.cloud.take()) {
          try {
            queued = await sendToCloud(row.id);
          } catch {
            queued = false;
          } finally {
            input.guard.settle(projected, queued ? projected : 0);
          }
          if (queued) report.framesQueued = (report.framesQueued ?? 0) + 1;
          else report.failed++;
          console.log(`${queued ? "SENT FOR FRAMES" : "FAILED"} ${row.sourcePath}`);
        } else input.guard.release(projected);
        continue;
      }
      // A finished video has no file on disk here; without a stored picture it is left for the app's "Tag again".
      if (row.sourcePath?.startsWith(FINISHED_PATH_PREFIX) && !(await headObject(sheetKey))) {
        input.guard.release(projected);
        report.skippedOther++;
        console.log(`SKIPPED ${row.sourcePath}: no stored picture yet; use "Tag again" in the app.`);
        continue;
      }
      const url = presignGet(sheetKey, 3600);
      const out = await tagAsset(
        input.apiKey,
        { type: "url", url },
        { brandName: input.target.name, brandContext: input.target.description, event: tagEventOf(row), sheet: kind === "video", finished: kind === "video" && row.section === "finished_edits", vocabulary: input.vocabulary },
        kind === "video",
        { allowRetry: () => input.guard.canSpend(projected) },
      );
      input.guard.settle(projected, out.usage.costUsd);
      if (out.ok) {
        await db.update(assets).set(retagColumns(row, out.record, out.usage, { vocabulary: input.vocabulary, sheet: kind === "video" })).where(eq(assets.id, row.id));
        await embedAsset(row.id);
        report.retagged++;
        console.log(`[${report.retagged + report.failed}/${plan.todo.length}] ${row.sourcePath}`);
      } else {
        report.failed++;
        console.log(`FAILED ${row.sourcePath}: ${out.error}`);
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(input.concurrency, plan.todo.length) }, worker));
  } finally {
    process.off("SIGINT", onSigint);
  }
  report.notReached = plan.todo.length - reached;
  if (input.cloud) {
    report.framesQueued ??= 0;
    report.framesCapped = input.cloud.capped;
  }
  report.stoppedByCost = input.guard.hitCeiling;
  report.spentUsd = input.guard.spentUsd;
  report.seconds = (Date.now() - started) / 1000;
  return report;
}
