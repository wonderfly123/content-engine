/**
 * Edit clips for a cut whose shots are library assets (`cut.clips`), with no computer involved:
 *
 *   editorClips  -> the shots for the browser's editor (asset ids, lengths, labels) and the footage it may use; asks
 *                   for any missing web copies (lib/assets/web-copy.ts)
 *   saveCloudClips -> checks the new list against the brand's library, then startRender. Returns at once; the view
 *                   says `rendering`.
 *   startRender  -> the one place a render job is built: records `clips.render` under the row lock, then sends the job
 *                   (lib/media/render-worker.ts). Accept on Review and edit uses it too (lib/reels/cloud-accept.ts) to
 *                   burn in opening text and captions and play a voice-over. A clip edit carries the text and voice-over
 *                   already in the video (`clips.burned`, `clips.voice`), so neither is lost, and burns the cut's captions
 *                   as they are now, worked out again for the new list. The job body is built here from stored settings
 *                   only: the browser never sends a colour, a pixel position or a caption time the job uses.
 *   applyRenderResult -> the container's signed callback: only for the job the row still names. On success the new
 *                   file becomes the cut's next version (review state kept; an accepted render moves the cut to Final
 *                   review; an accept queued on it is named in `queued`, for the route to start its render with
 *                   lib/reels/cloud-accept-queue.ts); on failure the old video stays (and a queued accept is dropped). A render that asked for text, a voice-over, captions or a
 *                   text size or colour and was not confirmed to have applied them (an older container) counts as failed.
 *   revertCloudClips -> back to the uploader's list and video (no render), when that file is still stored.
 *
 * A render in flight for more than 30 minutes counts as failed: views show it as failed straight away (renderState in
 * lib/reels/cloud-clips.ts, nothing written), and the next save, revert or accept clears it under the lock and records
 * it in `lastRender`. A late callback for that job still lands if nothing replaced the render meanwhile.
 *
 * Presigned links are made per job and never stored; the new file's key is derived here and kept on the row only.
 * Errors are plain sentences.
 */
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ensureWebCopies } from "@/lib/assets/web-copy";
import { lutKey, type LutName } from "@/lib/builder/luts";
import { storageRoom } from "@/lib/limits/storage";
import { postRenderJob, renderCallbackUrl, renderTarget, RENDER_LINK_SECONDS, RENDER_NOT_SET_UP, type RenderCallback, type RenderJob } from "@/lib/media/render-worker";
import { buildReelCutKey, VOICE_CONTENT_TYPES } from "@/lib/storage/keys";
import { headObject, presignGet, presignPut } from "@/lib/storage/r2";
import { brandTextPalette } from "./brand-text-color";
import { clipAssets, cloudClipsProblem } from "./cloud-assets";
import type { ResolvedCaptions } from "./captions";
import { assetIdsOf, carriedExtras, failRender, fromClip, hasCloudClips, landRender, liveRender, queuedAccept, renderAudioKey, renderTimedOut, revertToOriginal, sameClips, toClip, ACCEPT_ALREADY_IN, RENDER_TOO_LONG, RENDERING_NOW } from "./cloud-clips";
import { jobCaptions, jobText, notConfirmed } from "./render-job";
import type { Clip } from "./clips";
import { getUploadedCut, getUploadedRow, inScope, updateUploadedCut, type ReelCutRow } from "./stores/cloud";
import { NEEDS_LOCAL, inFirstReview } from "./stores/refusals";
import type { CloudClip, CloudRender, CutScope, CutText, CutVoice, ReelCutView, UploadedCut } from "./stores/types";

const { mediaObjects, reelCuts } = schema;

/** A shot as the clip editor gets it: `file` is the asset id; `max` its length; `label` its library title. */
export interface EditorCloudClip extends Clip {
  max: number;
  label: string;
}

/** A library video the cut uses, and whether its web copy can be played yet. */
export interface EditorFootage {
  id: string;
  label: string;
  seconds: number | null;
  ready: boolean;
}

export interface EditorClips {
  clips: EditorCloudClip[];
  footage: EditorFootage[];
  /** Why the web copies cannot be made right now (cloud rendering not set up, the container unreachable), or null. */
  problem: string | null;
}

/** The scope of the row (its own brand and workspace). */
const scopeOfRow = (row: Pick<ReelCutRow, "workspaceId" | "brandId">) => ({ workspaceId: row.workspaceId, brandId: row.brandId });

export async function editorClips(row: ReelCutRow, origin?: string | null): Promise<EditorClips> {
  if (!hasCloudClips(row.cut)) throw new Error(NEEDS_LOCAL.clips);
  const list = row.cut.clips!.list;
  const found = await clipAssets(scopeOfRow(row), assetIdsOf(row.cut));
  const missing = list.findIndex((c) => !found.has(c.assetId.toLowerCase()));
  if (missing >= 0) throw new Error(`Clip ${missing + 1} is no longer in this brand's library, so the clips cannot be edited here. Send the cut back with a note instead.`);
  const ensured = await ensureWebCopies([...found.keys()], scopeOfRow(row), origin);
  const ready = (id: string) => (ensured.statuses.get(id) ?? found.get(id)?.webCopy) === "ready";
  // A video whose length the library does not know can be trimmed but not extended past what the cut already uses.
  const usedEnd = (id: string) => Math.max(...list.filter((c) => c.assetId.toLowerCase() === id).map((c) => c.in + c.dur));
  return {
    clips: list.map((c) => {
      const asset = found.get(c.assetId.toLowerCase())!;
      return { ...toClip(c), file: asset.id, max: asset.maxSeconds ?? usedEnd(asset.id), label: asset.label };
    }),
    footage: [...found.values()].map((a) => ({ id: a.id, label: a.label, seconds: a.seconds, ready: ready(a.id) })),
    problem: ensured.problem,
  };
}

/** Throws when the cut cannot take an edit now. */
function refuseEdit(cut: UploadedCut, now: Date): void {
  if (!hasCloudClips(cut)) throw new Error(NEEDS_LOCAL.clips);
  if (!inFirstReview(cut.stage)) throw new Error("this cut is not waiting for review");
  if (liveRender(cut, now)) throw new Error(RENDERING_NOW);
  // Accepted, and its accept render is being started: the clips are final.
  if (queuedAccept(cut, now)) throw new Error(ACCEPT_ALREADY_IN);
}

/** A render older than 30 minutes, cleared under the lock and recorded as failed. */
export function clearTimedOut(cut: UploadedCut, now: Date): void {
  if (renderTimedOut(cut, now)) Object.assign(cut, failRender(cut, RENDER_TOO_LONG, null, now));
}

/**
 * Saves the reviewer's clip edit: checks it, then renders it (startRender). The same list as now does nothing.
 * The browser may only name assets the cut already uses (current list, original, render), all of its own brand.
 * The opening text and voice-over already in the video are rendered again over the new list.
 */
export async function saveCloudClips(scope: CutScope, ref: string, clips: Clip[], by: string, admin: boolean, origin?: string | null): Promise<ReelCutView> {
  const row = await getUploadedRow(scope, ref);
  if (!row) throw new Error("cut not found");
  refuseEdit(row.cut, new Date());
  const current = row.cut.clips!.list;
  // The editor does not know grades: a shot keeps the grade its asset had in the list being edited (a shot of another asset has none).
  const grades = new Map<string, LutName>();
  for (const c of current) if (c.lut && !grades.has(c.assetId.toLowerCase())) grades.set(c.assetId.toLowerCase(), c.lut);
  const list = clips.map(fromClip).map((c) => { const g = grades.get(c.assetId.toLowerCase()); return g ? { ...c, lut: g } : c; });
  const found = await clipAssets(scope, list.map((c) => c.assetId));
  const problem = cloudClipsProblem(list, found, new Set(assetIdsOf(row.cut)));
  if (problem) throw new Error(problem);
  if (sameClips(list, current)) return (await getUploadedCut(scope, ref, admin))!;
  const { text, voice, captions } = carriedExtras(row.cut, list, await brandTextPalette(scope.brandId, scope.slug));
  return startRender(scope, ref, {
    row,
    list,
    originals: new Map([...found].map(([id, a]) => [id, a.originalKey])),
    text,
    voice,
    captions,
    accept: false,
    by,
    change: (c, at) => {
      refuseEdit(c, at);
      if (!sameClips(c.clips!.list, current) || c.preview !== row.cut.preview) throw new Error("the clips changed; reload and try again");
    },
  }, admin, origin);
}

/** What startRender renders, and the check (and any further change) made under the row lock before it is recorded. */
export interface RenderStart {
  row: ReelCutRow;
  list: CloudClip[];
  /** Each library asset's original file key, by lowercase asset id (from clipAssets, so of the cut's own brand). */
  originals: Map<string, string>;
  text: CutText | null;
  voice: CutVoice | null;
  /** The captions to burn in, already worked out for `list` (lib/reels/captions.ts resolveCaptions). */
  captions: ResolvedCaptions | null;
  /** Started by Accept: when it lands the cut moves to Final review. */
  accept: boolean;
  by: string;
  /** Runs under the lock after a timed-out render is cleared; throws to refuse. May change more of the cut. */
  change: (cut: UploadedCut, at: Date) => void;
}

/** What a render job is made of: the cut (for its sound), the shots and their originals, and what it burns in or plays. */
export interface RenderInput {
  cut: Pick<UploadedCut, "clips" | "preview">;
  list: CloudClip[];
  originals: Map<string, string>;
  text: CutText | null;
  voice: CutVoice | null;
  captions: ResolvedCaptions | null;
}

/**
 * The one place a cut's render job body is built, from stored settings only (startRender, and the side render a
 * Download makes, lib/reels/cloud-download.ts). Links are presigned here for the job and never stored; the output goes
 * to `key`.
 */
export function renderJobFor(input: RenderInput, out: { jobId: string; key: string; callbackUrl: string }): RenderJob {
  const { list, text, voice, captions } = input;
  // The bed, else the uploaded video's audio: never a later render's (lib/reels/cloud-clips.ts renderAudioKey).
  const audioKey = renderAudioKey(input.cut);
  const original = (assetId: string) => {
    const k = input.originals.get(assetId.toLowerCase());
    if (!k) throw new Error("A clip is no longer in this brand's library, so the cut cannot be rendered. Send it back with a note instead.");
    return k;
  };
  return {
    kind: "render",
    jobId: out.jobId,
    clips: list.map((c) => ({ url: presignGet(original(c.assetId), RENDER_LINK_SECONDS), in: c.in, dur: c.dur, speed: c.speed, cropX: c.cropX ?? null, sound: Boolean(c.sound), ...(c.lut ? { lut: { url: presignGet(lutKey(c.lut), RENDER_LINK_SECONDS) } } : {}) })),
    audio: audioKey ? { url: presignGet(audioKey, RENDER_LINK_SECONDS) } : null,
    output: { url: presignPut(out.key, RENDER_LINK_SECONDS), contentType: "video/mp4" },
    callbackUrl: out.callbackUrl,
    ...(text ? { text: jobText(text) } : {}),
    ...(voice ? { voice: { url: presignGet(voice.key, RENDER_LINK_SECONDS) } } : {}),
    ...(captions ? { captions: jobCaptions(captions) } : {}),
  };
}

/**
 * Records `clips.render` under the row lock and sends the job. Every link is made before anything is recorded (a
 * storage problem refuses first) and none is stored. If the container does not take the job the render is cleared and
 * its plain sentence thrown; whatever `change` set besides stays.
 */
export async function startRender(scope: CutScope, ref: string, start: RenderStart, admin: boolean, origin?: string | null): Promise<ReelCutView> {
  const { row, list, text, voice, captions } = start;
  const target = renderTarget();
  const callbackUrl = renderCallbackUrl(origin);
  if (!target || !callbackUrl) throw new Error(RENDER_NOT_SET_UP);
  const room = await storageRoom(row.workspaceId);
  if (room.full) throw new Error("This organization is out of storage, so the edit cannot be rendered. Archive or delete files, then try again.");

  const jobId = randomUUID();
  const key = buildReelCutKey({ workspaceId: row.workspaceId, rowId: row.id, version: row.version + 1 });
  const job = renderJobFor({ cut: row.cut, list, originals: start.originals, text, voice, captions }, { jobId, key, callbackUrl });
  const render: CloudRender = {
    jobId,
    requestedAt: "",
    by: start.by,
    list,
    key,
    ...(text ? { text } : {}),
    ...(voice ? { voice: { key: voice.key, sizeBytes: voice.sizeBytes, contentType: voice.contentType } } : {}),
    ...(captions ? { captions } : {}),
    ...(start.accept ? { accept: true as const } : {}),
  };

  const recorded = await updateUploadedCut(scope, ref, (c) => {
    const at = new Date();
    clearTimedOut(c, at);
    start.change(c, at);
    c.clips = { ...c.clips!, render: { ...render, requestedAt: at.toISOString() } };
  }, admin);

  const sent = await postRenderJob(target, job);
  if (sent.ok) return recorded;
  await updateUploadedCut(scope, ref, (c) => {
    if (c.clips?.render?.jobId === jobId) c.clips = { ...c.clips, render: null };
  }, admin).catch(() => undefined);
  throw new Error(sent.error);
}

/** "Back to the original cut": the uploader's clips and video, with no render, when that file is still stored. */
export async function revertCloudClips(scope: CutScope, ref: string, admin: boolean): Promise<ReelCutView> {
  const row = await getUploadedRow(scope, ref);
  if (!row) throw new Error("cut not found");
  refuseEdit(row.cut, new Date());
  const original = row.cut.clips?.original;
  if (!original) throw new Error("this cut has not been edited");
  if (!(await headObject(original.key))) throw new Error("The original video is no longer stored, so it cannot be brought back.");
  await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(reelCuts).where(and(inScope(scope, ref), eq(reelCuts.status, "ready"))).for("update");
    if (!locked) throw new Error("cut not found");
    const now = new Date();
    const cut = structuredClone(locked.cut);
    clearTimedOut(cut, now);
    refuseEdit(cut, now);
    if (cut.clips?.original?.key !== original.key) throw new Error("the clips changed; reload and try again");
    const next = revertToOriginal({ cut, history: locked.history, version: locked.version }, now);
    next.cut.updatedAt = now.toISOString();
    await tx.update(reelCuts).set({ cut: next.cut, history: next.history, version: next.version, updatedAt: now }).where(eq(reelCuts.id, locked.id));
  });
  return (await getUploadedCut(scope, ref, admin))!;
}

/** The row whose render in flight is this job (any brand: the job id is the only thing a callback names). */
const renderJobIs = (jobId: string) => sql`${reelCuts.cut} -> 'clips' -> 'render' ->> 'jobId' = ${jobId}`;

/** The container's (already signature-checked) answer to a render job. Applied once; anything else is acknowledged and ignored. */
export async function applyRenderResult(r: RenderCallback): Promise<{ status: number; body: Record<string, unknown>; queued?: string }> {
  const jobId = r.jobId.toLowerCase();
  const ignored = { status: 200, body: { applied: false, reason: "unknown or superseded job" } };
  const [row] = await db.select({ id: reelCuts.id, cut: reelCuts.cut }).from(reelCuts).where(and(renderJobIs(jobId), eq(reelCuts.status, "ready"))).limit(1);
  const render = row?.cut.clips?.render;
  if (!row || render?.jobId !== jobId) return ignored;

  const what = render.accept ? "The new video" : "Your edit";
  let failure: string | null = r.ok ? null : r.error?.trim() ? `${what} could not be rendered (${r.error.trim().replace(/\.$/, "")}).` : `${what} could not be rendered.`;
  let size = 0;
  // Text, a voice-over, captions or a text look count only when the container says it applied them: an older one drops them without a word.
  const unconfirmed = r.ok ? notConfirmed(render, r) : null;
  if (unconfirmed) failure = unconfirmed;
  else if (r.ok) {
    const head = await headObject(render.key);
    if (!head || head.size !== r.sizeBytes || head.size === 0) failure = `${what} could not be rendered: the new video did not arrive whole.`;
    else size = head.size;
  }
  const compute = r.computeSeconds ?? null;

  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(reelCuts).where(and(eq(reelCuts.id, row.id), eq(reelCuts.status, "ready"))).for("update");
    if (!locked || locked.cut.clips?.render?.jobId !== jobId) return ignored;
    const now = new Date();
    if (failure !== null || !r.ok) {
      const cut = failRender(locked.cut, failure ?? `${what} could not be rendered.`, compute, now);
      cut.updatedAt = now.toISOString();
      await tx.update(reelCuts).set({ cut, updatedAt: now }).where(eq(reelCuts.id, locked.id));
      return { status: 200, body: { applied: true, rendered: false } };
    }
    const [media] = await tx
      .insert(mediaObjects)
      .values({
        workspaceId: locked.workspaceId,
        brandId: locked.brandId,
        kind: "preview",
        r2Key: render.key,
        filename: `${locked.cutId}-v${locked.version + 1}.mp4`,
        contentType: "video/mp4",
        sizeBytes: size,
        status: "ready",
        uploadedBy: render.by,
      })
      .returning({ id: mediaObjects.id });
    // A voice-over recorded on Review and edit counts against the workspace's storage from now on, like the bed.
    const voice = render.accept ? render.voice : null;
    if (voice) {
      await tx.insert(mediaObjects).values({
        workspaceId: locked.workspaceId,
        brandId: locked.brandId,
        kind: "preview",
        r2Key: voice.key,
        filename: `${locked.cutId}-v${locked.version + 1}-voice.${VOICE_CONTENT_TYPES[voice.contentType]}`,
        contentType: voice.contentType,
        sizeBytes: voice.sizeBytes,
        status: "ready",
        uploadedBy: render.by,
      });
    }
    const next = landRender(locked, { key: render.key, mediaId: media.id, seconds: r.seconds, computeSeconds: compute, now });
    next.cut.updatedAt = now.toISOString();
    await tx.update(reelCuts).set({ cut: next.cut, history: next.history, version: next.version, updatedAt: now }).where(eq(reelCuts.id, locked.id));
    // An accept queued on this edit: the caller starts its render now (lib/reels/cloud-accept-queue.ts).
    return { status: 200, body: { applied: true, rendered: true, version: next.version }, ...(next.cut.clips?.queuedAccept ? { queued: locked.id } : {}) };
  });
}
