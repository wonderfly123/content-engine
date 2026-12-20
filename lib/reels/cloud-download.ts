/**
 * Download on Review and edit gives the video the player shows: the current clips with the opening text, captions and
 * voice-over the reviewer has chosen, as pressing Accept would render them, without accepting.
 *
 *   prepareDownload -> POST /api/reels/download. A cut that is not a cloud-clips cut in Review and edit, or whose video
 *                      already has exactly those choices (lib/reels/cloud-accept.ts acceptPlan, the same decision Accept
 *                      makes), downloads its own file at once (`file`). Otherwise a side render is started with the
 *                      same job body Accept would send (lib/reels/cloud-render.ts renderJobFor) and recorded in
 *                      `clips.download` with the fingerprint of its inputs (lib/reels/download-plan.ts). Pressing again
 *                      with nothing changed reuses the file; a changed choice renders afresh.
 *   applyDownloadResult -> the render callback for such a job: the file is checked and the download marked ready or
 *                      failed. Null for any other job, so lib/reels/cloud-render.ts applyRenderResult handles it.
 *   downloadLink     -> GET /api/reels/download: a short link to the ready file, named from the cut's title and version.
 *
 * A side render never touches the cut's video, version, stage, text, notes or the accept queue, and the row's
 * `updatedAt` stays: only `clips.download` is written. The storage key never comes from or goes to the browser.
 */
import { randomUUID } from "node:crypto";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { storageRoom } from "@/lib/limits/storage";
import { postRenderJob, renderCallbackUrl, renderTarget, RENDER_NOT_SET_UP, type RenderCallback } from "@/lib/media/render-worker";
import { buildReelDownloadKey } from "@/lib/storage/keys";
import { deleteObject, headObject, presignGet } from "@/lib/storage/r2";
import { acceptPlan, checkedRecording, renderOriginals, type CloudAcceptInput } from "./cloud-accept";
import { acceptFinishing, hasCloudClips, liveRender, renderAudioKey, sameClips, RENDERING_NOW } from "./cloud-clips";
import { renderJobFor } from "./cloud-render";
import { downloadName } from "./download-name";
import { downloadFingerprint, downloadStep, mayRenderDownload, DOWNLOAD_CHANGED, DOWNLOAD_FAILED, type CloudDownload } from "./download-plan";
import { notConfirmed } from "./render-job";
import { MEDIA_LINK_SECONDS, getUploadedRow, inScope } from "./stores/cloud";
import { capabilityOf } from "./stores/local-files";
import { inFirstReview } from "./stores/refusals";
import { isPictureKind, type CutScope, type UploadedCut } from "./stores/types";

const { reelCuts } = schema;

export const DOWNLOAD_PICTURES = "Pictures are downloaded one by one with Download pictures.";
export const DOWNLOAD_AFTER_ACCEPT = "You accepted this cut. Download it from Final review when it is finished.";

/** The reviewer's choices on the page, as Accept sends them, and whether this is a press of Download (`start`) or a check on a render. */
export type DownloadInput = Pick<CloudAcceptInput, "voice" | "hook" | "placement" | "style"> & { start: boolean };

export type DownloadAnswer = { state: "file" } | { state: "ready"; fingerprint: string } | { state: "rendering" } | { state: "failed"; error: string };

/**
 * Changes only `clips.download` of the row, under its lock: the row's `updatedAt`, version and everything else stay.
 * `change` sees the stored cut; it may throw to refuse. Returns what `change` returned, or null when the row is gone.
 */
async function withDownload<T>(where: SQL, change: (cut: UploadedCut) => T): Promise<{ out: T } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(reelCuts).where(and(where, eq(reelCuts.status, "ready"))).for("update");
    if (!row?.cut.clips) return null;
    const cut: UploadedCut = structuredClone(row.cut);
    const out = change(cut);
    // Only the download field is taken from the change: nothing else on the cut can move.
    const next: UploadedCut = { ...row.cut, clips: { ...row.cut.clips, download: cut.clips?.download ?? null } };
    await tx.update(reelCuts).set({ cut: next }).where(eq(reelCuts.id, row.id));
    return { out };
  });
}

/** Answers a press of Download (or a check on its render) for a video cut. Throws a plain sentence to refuse. */
export async function prepareDownload(scope: CutScope, ref: string, input: DownloadInput, admin: boolean, ctx: { by: string; origin?: string | null }): Promise<DownloadAnswer> {
  const row = await getUploadedRow(scope, ref);
  if (!row) throw new Error("cut not found");
  const cut = row.cut;
  if (isPictureKind(cut.kind)) throw new Error(DOWNLOAD_PICTURES);
  const cap = await capabilityOf(row, admin);
  const facts = { picture: false, cloudClips: hasCloudClips(cut), local: cap.local, firstReview: inFirstReview(cut.stage), renderer: Boolean(renderTarget()) };
  if (!mayRenderDownload(facts) || !cut.preview) return { state: "file" };
  const now = new Date();
  if (acceptFinishing(cut, now)) throw new Error(DOWNLOAD_AFTER_ACCEPT);
  if (liveRender(cut, now)) throw new Error(RENDERING_NOW);

  // Exactly what Accept would render for these choices; nothing to add means the current video is it.
  const plan = await acceptPlan(scope, row, input);
  if (!plan.needed) return { state: "file" };
  const voice = input.voice ? await checkedRecording(cut) : null;
  const list = cut.clips!.list;
  const fingerprint = downloadFingerprint({ preview: cut.preview, audioKey: renderAudioKey(cut), list, text: plan.wanted, voice, captions: plan.captions });
  const step = downloadStep(cut.clips?.download, fingerprint, now, input.start);
  if (step.step === "ready") return { state: "ready", fingerprint };
  if (step.step === "rendering") return { state: "rendering" };
  if (step.step === "failed") return { state: "failed", error: step.error };

  const target = renderTarget();
  const callbackUrl = renderCallbackUrl(ctx.origin);
  if (!target || !callbackUrl) throw new Error(RENDER_NOT_SET_UP);
  const room = await storageRoom(row.workspaceId);
  if (room.full) throw new Error("This organization is out of storage, so the download cannot be made. Archive or delete files, then try again.");
  const originals = await renderOriginals(scope, list);
  const jobId = randomUUID();
  const key = buildReelDownloadKey({ workspaceId: row.workspaceId, rowId: row.id });
  const job = renderJobFor({ cut, list, originals, text: plan.wanted, voice, captions: plan.captions }, { jobId, key, callbackUrl });
  const record: CloudDownload = {
    jobId, requestedAt: new Date().toISOString(), by: ctx.by, fingerprint, key, status: "rendering",
    ...(plan.wanted ? { text: plan.wanted } : {}),
    ...(voice ? { voice } : {}),
    ...(plan.captions ? { captions: plan.captions } : {}),
  };

  const replaced = await withDownload(inScope(scope, ref), (c) => {
    const at = new Date();
    if (!inFirstReview(c.stage) || acceptFinishing(c, at)) throw new Error(DOWNLOAD_AFTER_ACCEPT);
    if (liveRender(c, at)) throw new Error(RENDERING_NOW);
    if (c.preview !== cut.preview || !sameClips(c.clips!.list, list)) throw new Error(DOWNLOAD_CHANGED);
    if (voice && c.clips?.voiceUpload?.key !== voice.key) throw new Error(DOWNLOAD_CHANGED);
    const old = c.clips!.download ?? null;
    c.clips = { ...c.clips!, download: record };
    return old;
  });
  if (!replaced) throw new Error("cut not found");
  // The file of an earlier download goes: one per cut is kept.
  if (replaced.out?.key && replaced.out.key !== key) await deleteObject(replaced.out.key).catch(() => undefined);

  const sent = await postRenderJob(target, job);
  if (sent.ok) return { state: "rendering" };
  await withDownload(eq(reelCuts.id, row.id), (c) => {
    if (c.clips?.download?.jobId === jobId) c.clips = { ...c.clips, download: { ...c.clips.download, status: "failed", error: sent.error.slice(0, 300) } };
  }).catch(() => undefined);
  return { state: "failed", error: sent.error };
}

/** The row whose download in flight is this job (any brand: the job id is the only thing a callback names). */
const downloadJobIs = (jobId: string) => sql`${reelCuts.cut} -> 'clips' -> 'download' ->> 'jobId' = ${jobId}`;

/**
 * The container's (already signature-checked) answer to a download render; null when the job is not a download, so
 * the caller passes it on. Only this cut's `clips.download` changes, and only for the job it still names.
 */
export async function applyDownloadResult(r: RenderCallback): Promise<{ status: number; body: Record<string, unknown> } | null> {
  if (r.kind !== "render") return null;
  const jobId = r.jobId.toLowerCase();
  const [row] = await db.select({ id: reelCuts.id, cut: reelCuts.cut }).from(reelCuts).where(and(downloadJobIs(jobId), eq(reelCuts.status, "ready"))).limit(1);
  const d = row?.cut.clips?.download;
  if (!row || d?.jobId !== jobId) return null;

  let failure: string | null = r.ok ? null : r.error?.trim() ? `${DOWNLOAD_FAILED.replace(/\.$/, "")} (${r.error.trim().replace(/\.$/, "")}).` : DOWNLOAD_FAILED;
  let size = 0;
  if (r.ok) {
    // Text, a voice-over or captions count only when the container says it applied them, as for any render.
    failure = notConfirmed({ jobId, requestedAt: d.requestedAt, by: d.by, list: [], key: d.key, text: d.text ?? null, voice: d.voice ?? null, captions: d.captions ?? null }, r);
    if (!failure) {
      const head = await headObject(d.key);
      if (!head || head.size !== r.sizeBytes || head.size === 0) failure = `${DOWNLOAD_FAILED} The video did not arrive whole.`;
      else size = head.size;
    }
  }
  const applied = await withDownload(eq(reelCuts.id, row.id), (c) => {
    const cur = c.clips?.download;
    if (!cur || cur.jobId !== jobId) return false;
    c.clips = { ...c.clips!, download: failure ? { ...cur, status: "failed", error: failure.slice(0, 300) } : { ...cur, status: "ready", sizeBytes: size } };
    return true;
  });
  return { status: 200, body: applied?.out ? { applied: true, rendered: !failure } : { applied: false, reason: "unknown or superseded job" } };
}

/** A short link to the cut's ready download made from these settings, saved under the cut's name; null when there is none. */
export async function downloadLink(scope: CutScope, ref: string, fingerprint: string): Promise<string | null> {
  const row = await getUploadedRow(scope, ref);
  const d = row?.cut.clips?.download;
  if (!row || !d || d.status !== "ready" || d.fingerprint !== fingerprint) return null;
  return presignGet(d.key, MEDIA_LINK_SECONDS, { downloadAs: downloadName({ title: row.cut.title, version: row.version, file: "preview" }) });
}
