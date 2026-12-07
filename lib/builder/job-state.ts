/**
 * Reading a cloud job back (get_cloud_job) and using a finished render (start_cut_upload `from_render`). The state comes
 * from the render service (lib/media/render-worker.ts getRenderJob, owner = the brand id); a finished render's files are
 * presigned for an hour from the keys derived here. Plain sentences throughout.
 */
import { z } from "zod";
import { getRenderJob, type BuilderResult } from "@/lib/media/render-worker";
import { getObjectText, headObject, presignGet } from "@/lib/storage/r2";
import { BUILDER_LINK_SECONDS, jobKey, POLL_HINT, refuse, requireTarget, sheetFile, UUID_RE, withStorage, type BuilderScope } from "./common";

const metaSchema = z.object({ seconds: z.number(), sheets: z.array(z.object({ sheet: z.number().int(), description: z.string() })), hookBurned: z.boolean().optional(), captionsBurned: z.boolean().optional() });

async function readMeta(scope: BuilderScope, jobId: string) {
  try {
    const text = await getObjectText(jobKey(scope, jobId, "meta.json"));
    const meta = text ? metaSchema.safeParse(JSON.parse(text)) : null;
    return meta?.success ? meta.data : null;
  } catch {
    return null;
  }
}

export const BURNED_IN_REFUSAL =
  "That render has the opening text or captions burned into the video, so it cannot become a cut: the cut is uploaded clean so Accept can render the text. " +
  "Render it again without hook and captions (report: false is fine), then pass them to finish_cut_upload as settings.";

async function sheetDescriptions(scope: BuilderScope, jobId: string): Promise<Map<number, string>> {
  const meta = await readMeta(scope, jobId);
  return new Map(meta ? meta.sheets.map((s) => [s.sheet, s.description]) : []);
}

/** One cloud job as a builder sees it. */
export type CloudJobView = Record<string, unknown> & { state: "queued" | "running" | "done" | "failed" };

const isTranscript = (r: Extract<BuilderResult, { ok: true }>): r is Extract<BuilderResult, { ok: true }> & { segments: unknown[]; text: string } => "segments" in r;

/** The state of a job started by render_preview or transcribe, with links to its files when a render is done. */
export async function getCloudJob(scope: BuilderScope, id: string): Promise<CloudJobView> {
  const target = requireTarget();
  if (!UUID_RE.test(id)) throw refuse("id must be the render_id or transcribe_id a cloud job returned.");
  const state = await getRenderJob(target, id.toLowerCase(), scope.brandId);
  if (state.status === "not_found" || state.status === "error") throw refuse(state.error);
  if (state.status !== "done") {
    return { state: state.status, id, next: `${state.status === "queued" ? "Waiting for a free render slot or a cold start (up to about 3 minutes)." : "Running."} ${POLL_HINT}` };
  }
  const r = state.result;
  if (!r.ok) return { state: "failed", id, error: r.error?.trim() || "The job failed without saying why.", next: "Fix what the error says and start the job again." };
  if (isTranscript(r)) {
    return {
      state: "done",
      id,
      kind: "transcribe",
      seconds: r.seconds,
      hasAudio: r.hasAudio ?? r.text.length > 0,
      meanDb: r.meanDb ?? null,
      maxDb: r.maxDb ?? null,
      text: r.text,
      segments: r.segments,
      next: "Times are seconds from the start of the part you asked for (from). Read the words end to end against the picture before using them as captions.",
    };
  }
  const link = (file: string) => withStorage(() => presignGet(jobKey(scope, id, file), BUILDER_LINK_SECONDS));
  const notes = await sheetDescriptions(scope, id);
  const sheetCount = r.report?.sheets ?? 0;
  const sheets = await Promise.all(
    Array.from({ length: sheetCount }, async (_, i) => ({
      sheet: i + 1,
      url: await link(sheetFile(i + 1)),
      shows: notes.get(i + 1) ?? "See the sheets list render_preview returned for what each tile shows.",
    })),
  );
  return {
    state: "done",
    id,
    kind: "render",
    seconds: r.seconds,
    size_bytes: r.sizeBytes,
    video_url: await link("video.mp4"),
    ...(r.bedSizeBytes ? { bed_url: await link("bed.m4a"), bed_size_bytes: r.bedSizeBytes } : {}),
    ...(r.report ? { report: { black: r.report.black, freeze: r.report.freeze, lufs: r.report.lufs, true_peak: r.report.truePeak }, sheets } : {}),
    luts_applied: r.luts ?? false,
    // Where the time went: container seconds per phase, and how many shots came from the shot cache.
    ...(r.computeSeconds != null ? { compute_seconds: r.computeSeconds } : {}),
    ...(r.phases ? { phases: r.phases } : {}),
    ...(r.shots ? { shots: r.shots } : {}),
    links_valid_for: "1 hour",
    next: "Download what you need with curl (the links last an hour). To put this cut in review, call start_cut_upload with from_render set to this id: no upload is needed.",
  };
}

export interface FinishedRender {
  seconds: number;
  sizeBytes: number;
  videoKey: string;
  bed: { key: string; sizeBytes: number } | null;
}

/** A finished render of this brand's, ready to become a cut: its length, files and sizes (checked in storage), or the refusal. */
export async function finishedRender(scope: BuilderScope, renderId: string): Promise<FinishedRender> {
  const target = requireTarget();
  if (!UUID_RE.test(renderId)) throw refuse("from_render must be the render_id render_preview returned.");
  const id = renderId.toLowerCase();
  const state = await getRenderJob(target, id, scope.brandId);
  if (state.status === "not_found" || state.status === "error") throw refuse(state.error);
  if (state.status !== "done") throw refuse(`That render is still ${state.status === "queued" ? "waiting" : "running"}. ${POLL_HINT} Then call start_cut_upload again.`);
  const r = state.result;
  if (!r.ok) throw refuse(`That render failed (${r.error?.trim() || "no reason given"}), so it cannot become a cut. Fix it and render again.`);
  if (isTranscript(r)) throw refuse("That id is a transcription, not a render.");
  const meta = await readMeta(scope, id);
  if (meta?.hookBurned || meta?.captionsBurned) throw refuse(BURNED_IN_REFUSAL);
  const videoKey = jobKey(scope, id, "video.mp4");
  const head = await withStorage(() => headObject(videoKey));
  if (!head || head.size !== r.sizeBytes) throw refuse("The rendered video is not in storage whole. Render it again.");
  let bed: FinishedRender["bed"] = null;
  if (r.bedSizeBytes) {
    const bedKey = jobKey(scope, id, "bed.m4a");
    const bedHead = await withStorage(() => headObject(bedKey));
    if (!bedHead || bedHead.size !== r.bedSizeBytes) throw refuse("The render's sound bed is not in storage whole. Render it again.");
    bed = { key: bedKey, sizeBytes: bedHead.size };
  }
  return { seconds: r.seconds, sizeBytes: head.size, videoKey, bed };
}
