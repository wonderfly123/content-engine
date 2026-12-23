/**
 * Adding, replacing and removing pictures of a carousel or single picture post on Review and edit. The rules are in
 * ./slide-pictures.ts (pure); this file does the database, storage and render service:
 *
 *   startPictureFileUpload -> POST /api/reels/slide-pictures/upload: a picture from the reviewer's computer goes
 *                             straight to R2 with an hour-long link (a request to the app is capped near 4.5 MB). The key
 *                             is built here from the row's own workspace and id and kept on the row (`pictureUploads`);
 *                             the browser only gets an upload id back.
 *   startSlidePicture      -> POST /api/reels/slide-pictures (add or replace): the source (that upload, or a library
 *                             picture of the same brand) is sent to the render service as a `prepare` job that makes the
 *                             clean slide (upright, the whole picture scaled to cover the post's frame, no metadata;
 *                             the reviewer's focus becomes its first frame). The new slide is recorded as on its way (`slidePrepares`).
 *   removeSlidePicture     -> POST /api/reels/slide-pictures (remove): at once, under the row lock.
 *   applyPrepareResult     -> the render service's signed callback (app/api/media/render): only for a job the row still
 *                             names. The file is checked as finish_carousel_upload checks one (it arrived whole, a JPEG
 *                             with no Exif, XMP or IPTC, covering the post's frame) before it lands;
 *                             otherwise the new slide is dropped (or the replaced one stays) with a plain sentence.
 *
 * The reviewer's upload is deleted from R2 once its job ends (it is never counted: like a voice-over recording it is
 * not a media object). A new slide counts against storage through its media_objects row. A removed or replaced slide's
 * files stay on R2 and keep counting, as a replaced version's files do.
 */
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { storageRoom } from "@/lib/limits/storage";
import { postRenderJob, refusedAsOldService, renderCallbackUrl, renderTarget, RENDER_LINK_SECONDS, RENDER_NOT_SET_UP, type PrepareCallback, type PrepareJob } from "@/lib/media/render-worker";
import { buildReelPictureUploadKey, buildReelSlideKey, pictureUploadType } from "@/lib/storage/keys";
import { deleteObject, headObject, presignGet, presignPut } from "@/lib/storage/r2";
import { libraryPicture, NOT_A_LIBRARY_PICTURE } from "./picture-assets";
import { JPEG_SCAN_BYTES, jpegMetadataMarkers, jpegSize } from "./picture-scan";
import { MAX_SLIDE_BYTES, readStoredHead } from "./picture-uploads";
import {
  addPrepare, applyRemoveSlide, clearStalePrepares, dropPrepare, failPrepare, landPrepare, livePrepares, planAdd, planReplace, refusePictureChange,
  MAX_PICTURE_UPLOAD_BYTES, NOT_A_PICTURE_TYPE, PICTURE_UPLOAD_LINK_SECONDS, PICTURES_NO_ROOM, PREPARE_NEEDS_NEW_SERVICE, PREPARE_TOO_LONG, SLIDE_ROOM_BYTES, UPLOAD_MISSING, UPLOAD_TOO_BIG, UPLOADS_KEPT,
} from "./slide-pictures";
import { OLD_SERVICE_HEIGHT } from "./picture-render-rules";
import { coversFrame, postFrameOf, type PictureSize } from "./slide-frame";
import { getUploadedRow, updateUploadedCut } from "./stores/cloud";
import type { CutScope, ReelCutView, SlidePrepare, UploadedCut } from "./stores/types";

const { mediaObjects, reelCuts } = schema;

export interface PictureUploadStarted {
  uploadId: string;
  uploadUrl: string;
  uploadHeaders: Record<string, string>;
}

/** Records where the browser will put one picture and returns the link for it. */
export async function startPictureFileUpload(scope: CutScope, ref: string, input: { contentType: string; sizeBytes: number }, by: string, admin = false): Promise<PictureUploadStarted> {
  const contentType = pictureUploadType(input.contentType);
  if (!contentType) throw new Error(NOT_A_PICTURE_TYPE);
  if (!Number.isInteger(input.sizeBytes) || input.sizeBytes < 1) throw new Error("That picture is empty.");
  if (input.sizeBytes > MAX_PICTURE_UPLOAD_BYTES) throw new Error(UPLOAD_TOO_BIG);
  const row = await getUploadedRow(scope, ref);
  if (!row) throw new Error("cut not found");
  refusePictureChange(row.cut, new Date());
  const room = await storageRoom(row.workspaceId);
  if (room.full || room.usedBytes + input.sizeBytes > room.limitBytes) throw new Error(PICTURES_NO_ROOM);

  const uploadId = randomUUID();
  const key = buildReelPictureUploadKey({ workspaceId: row.workspaceId, rowId: row.id, uploadId, contentType });
  // The link first: a storage problem refuses before anything is recorded.
  const uploadUrl = presignPut(key, PICTURE_UPLOAD_LINK_SECONDS);
  await updateUploadedCut(scope, ref, (c) => {
    refusePictureChange(c, new Date());
    const upload = { id: uploadId, key, sizeBytes: input.sizeBytes, contentType, startedAt: new Date().toISOString(), by };
    c.pictureUploads = [...(c.pictureUploads ?? []), upload].slice(-UPLOADS_KEPT);
  }, admin);
  return { uploadId, uploadUrl, uploadHeaders: { "Content-Type": contentType } };
}

export interface SlidePictureInput {
  action: "add" | "replace";
  /** replace: the slide it takes the place of. */
  file?: string;
  /** add: where it goes (0 is first); absent: the end. */
  at?: number;
  source: { upload: string } | { asset: string };
  /** The point kept in view, 0 to 1 across and down. */
  focus: { x: number; y: number };
}

/** Where the picture comes from: the reviewer's upload on this row (checked to have arrived) or a library picture of this brand. */
async function sourceOf(scope: CutScope, cut: UploadedCut, source: SlidePictureInput["source"]): Promise<{ key: string; uploadId?: string; assetId?: string }> {
  if ("asset" in source) {
    const found = await libraryPicture(scope, source.asset);
    if (!found) throw new Error(NOT_A_LIBRARY_PICTURE);
    return { key: found.originalKey, assetId: found.id };
  }
  const upload = cut.pictureUploads?.find((u) => u.id === source.upload.toLowerCase());
  if (!upload) throw new Error(UPLOAD_MISSING);
  const head = await headObject(upload.key);
  if (!head || !(head.size > 0)) throw new Error(UPLOAD_MISSING);
  if (head.size > MAX_PICTURE_UPLOAD_BYTES) throw new Error(UPLOAD_TOO_BIG);
  return { key: upload.key, uploadId: upload.id };
}

/** Starts making a new slide from a picture (add, or replace slide `file`). Returns the cut and the id the browser shows its picture under while it is made. */
export async function startSlidePicture(scope: CutScope, ref: string, input: SlidePictureInput, ctx: { by: string; origin?: string | null }, admin = false): Promise<{ cut: ReelCutView; id: string }> {
  const target = renderTarget();
  const callbackUrl = renderCallbackUrl(ctx.origin);
  if (!target || !callbackUrl) throw new Error(RENDER_NOT_SET_UP);
  const row = await getUploadedRow(scope, ref);
  if (!row) throw new Error("cut not found");
  const now = new Date();
  refusePictureChange(row.cut, now);
  const plan = input.action === "add" ? planAdd(row.cut, input.at, now) : planReplace(row.cut, input.file ?? "", now);
  const room = await storageRoom(row.workspaceId);
  if (room.full || room.usedBytes + SLIDE_ROOM_BYTES > room.limitBytes) throw new Error(PICTURES_NO_ROOM);
  const source = await sourceOf(scope, row.cut, input.source);

  const jobId = randomUUID();
  const key = buildReelSlideKey({ workspaceId: row.workspaceId, rowId: row.id, version: row.version, uploadId: jobId, file: plan.file });
  const height = postFrameOf(row.cut).height;
  const focus = { x: input.focus.x, y: input.focus.y };
  // `whole`: keep the whole picture (an older service ignores it and crops around the focus, which is a safe fallback).
  const job: PrepareJob = {
    kind: "prepare",
    jobId,
    width: 1080,
    height,
    source: { url: presignGet(source.key, RENDER_LINK_SECONDS) },
    focus,
    whole: true,
    output: { url: presignPut(key, RENDER_LINK_SECONDS), contentType: "image/jpeg" },
    callbackUrl,
  };
  const uploadEntry = source.uploadId ? row.cut.pictureUploads?.find((u) => u.id === source.uploadId) : undefined;

  const recorded = await updateUploadedCut(scope, ref, (c) => {
    const at = new Date();
    clearStalePrepares(c, at);
    refusePictureChange(c, at);
    const again = input.action === "add" ? planAdd(c, input.at, at) : planReplace(c, input.file ?? "", at);
    if (again.file !== plan.file || postFrameOf(c).height !== height) throw new Error("The pictures changed meanwhile. Try again.");
    if (source.uploadId && !c.pictureUploads?.some((u) => u.id === source.uploadId)) throw new Error(UPLOAD_MISSING);
    const item: SlidePrepare = {
      jobId, requestedAt: at.toISOString(), by: ctx.by, action: input.action, file: plan.file, at: again.at, key, focus,
      ...(source.uploadId ? { uploadKey: source.key } : {}), ...(source.assetId ? { assetId: source.assetId } : {}),
    };
    addPrepare(c, item, at);
    // An upload is used once.
    if (source.uploadId) c.pictureUploads = c.pictureUploads!.filter((u) => u.id !== source.uploadId);
    if (c.pictureUploads && c.pictureUploads.length === 0) delete c.pictureUploads;
  }, admin);

  const sent = await postRenderJob(target, job);
  if (sent.ok) return { cut: recorded, id: jobId };
  // Not sent: take the new slide back off and keep the upload, so adding it again works.
  await updateUploadedCut(scope, ref, (c) => {
    dropPrepare(c, jobId);
    if (uploadEntry && !c.pictureUploads?.some((u) => u.id === uploadEntry.id)) c.pictureUploads = [...(c.pictureUploads ?? []), uploadEntry].slice(-UPLOADS_KEPT);
  }, admin).catch(() => undefined);
  throw new Error(refusedAsOldService(sent.error) || OLD_SERVICE_HEIGHT.test(sent.error) ? PREPARE_NEEDS_NEW_SERVICE : sent.error);
}

/** Removes slide `file` at once (its text goes with it). */
export function removeSlidePicture(scope: CutScope, ref: string, file: string, admin = false): Promise<ReelCutView> {
  return updateUploadedCut(scope, ref, (c) => {
    const now = new Date();
    clearStalePrepares(c, now);
    applyRemoveSlide(c, file, now);
  }, admin);
}

/** The row with this new picture on its way (any brand: the job id is the only thing a callback names). */
const prepareJobIs = (jobId: string) => sql`${reelCuts.cut} -> 'slidePrepares' @> ${JSON.stringify([{ jobId }])}::jsonb`;

/** Why the made file cannot be a slide, or its size and pixels: it must cover the post's frame (exactly the frame from an older service). */
async function checkMade(key: string, reported: { sizeBytes: number; width: number; height: number }, frame: PictureSize): Promise<{ error: string } | { sizeBytes: number; width: number; height: number }> {
  const bad = { error: "The new picture did not arrive whole." };
  const head = await headObject(key);
  if (!head || !(head.size > 0) || head.size !== reported.sizeBytes || head.size > MAX_SLIDE_BYTES) return bad;
  const bytes = await readStoredHead(key, Math.min(head.size, JPEG_SCAN_BYTES));
  if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return bad;
  if (jpegMetadataMarkers(bytes).length) return { error: "The new picture still carried metadata, so it was not used." };
  const size = jpegSize(bytes);
  if (!size || size.width !== reported.width || size.height !== reported.height || !coversFrame(size, frame)) return bad;
  return { sizeBytes: head.size, ...size };
}

/** The render service's (already signature-checked) answer to a prepare job. Applied once; anything else is acknowledged and ignored. */
export async function applyPrepareResult(r: PrepareCallback): Promise<{ status: number; body: Record<string, unknown> }> {
  const jobId = r.jobId.toLowerCase();
  const ignored = { status: 200, body: { applied: false, reason: "unknown or superseded job" } };
  const [row] = await db.select({ id: reelCuts.id, cut: reelCuts.cut }).from(reelCuts).where(and(prepareJobIs(jobId), eq(reelCuts.status, "ready"))).limit(1);
  const item = row?.cut.slidePrepares?.find((p) => p.jobId === jobId);
  if (!row || !item) return ignored;

  let failure: string | null = r.ok ? null : r.error?.trim() ? `The picture could not be added (${r.error.trim().replace(/\.$/, "")}).` : "The picture could not be added.";
  let made: { sizeBytes: number; width: number; height: number } | null = null;
  if (r.ok) {
    const checked = await checkMade(item.key, r.pictures[0], postFrameOf(row.cut)).catch(() => ({ error: "The new picture could not be checked. Try adding it again." }));
    if ("error" in checked) failure = checked.error;
    else made = checked;
  }

  const answer = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(reelCuts).where(and(eq(reelCuts.id, row.id), eq(reelCuts.status, "ready"))).for("update");
    if (!locked?.cut.slidePrepares?.some((p) => p.jobId === jobId)) return ignored;
    const now = new Date();
    if (!livePrepares(locked.cut, now).some((p) => p.jobId === jobId)) failure = PREPARE_TOO_LONG;
    let cut: UploadedCut;
    let landed = false;
    if (failure !== null || !made) {
      cut = failPrepare(locked.cut, jobId, failure ?? "The picture could not be added.", now);
    } else {
      const outcome = landPrepare(locked.cut, jobId, { key: item.key, sizeBytes: made.sizeBytes, mediaId: null, width: made.width, height: made.height }, now);
      cut = outcome.cut;
      landed = outcome.landed;
      if (landed) {
        const [media] = await tx
          .insert(mediaObjects)
          .values({ workspaceId: locked.workspaceId, brandId: locked.brandId, kind: "preview", r2Key: item.key, filename: `${locked.cutId}-v${locked.version}-${item.file}`, contentType: "image/jpeg", sizeBytes: made.sizeBytes, status: "ready", uploadedBy: item.by })
          .returning({ id: mediaObjects.id });
        const slide = cut.slides?.find((s) => s.key === item.key);
        if (slide) slide.mediaId = media?.id ?? null;
        if (cut.slides?.[0]?.key === item.key && media?.id) cut.mediaId = media.id;
      }
    }
    cut.updatedAt = now.toISOString();
    await tx.update(reelCuts).set({ cut, updatedAt: now }).where(eq(reelCuts.id, locked.id));
    return { status: 200, body: { applied: true, added: landed } };
  });
  // The reviewer's own upload is not needed any more, whatever happened (best effort: a leftover file is harmless).
  if (item.uploadKey && answer.body.applied) await deleteObject(item.uploadKey).catch(() => undefined);
  return answer;
}
