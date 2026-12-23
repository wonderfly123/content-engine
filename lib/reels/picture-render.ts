/**
 * Accept for a carousel or single picture post with text or a zoom on its slides, and the render that puts them on:
 *
 *   acceptPictures      -> Accept (lib/reels/stores/review.ts acceptCut). When no slide's text or zoom differs from its burned
 *                          copy, the cut goes straight to Final review as before (slides whose text was removed go back
 *                          to their clean picture). Otherwise the slides that need it are burned in the cloud
 *                          (startPicturesRender): the cut stays in Review and edit and moves to Final review when the
 *                          render lands.
 *   applyPicturesResult -> the render service's signed callback (app/api/media/render): only for the job the row still
 *                          names. On success each slide gets its copy (`slide.burned`) and the cover follows; on failure
 *                          the pictures stay as they were and the cut stays in review with a plain sentence; Accept again
 *                          tries again.
 *
 * Every burn is made from the clean picture, so text never compounds. Links are presigned per job and never stored; the
 * copies' keys are built here from the row's own ids. A render in flight for more than 30 minutes counts as failed.
 */
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { storageRoom } from "@/lib/limits/storage";
import { postRenderJob, refusedAsOldService, renderCallbackUrl, renderTarget, RENDER_LINK_SECONDS, RENDER_NOT_SET_UP, type PicturesCallback, type PicturesJob } from "@/lib/media/render-worker";
import { buildReelSlideKey } from "@/lib/storage/keys";
import { headObject, presignGet, presignPut } from "@/lib/storage/r2";
import { STORY_MAX_PICTURE_BYTES, STORY_PICTURE_TOO_BIG } from "@/lib/publishing/story-limits";
import {
  clearPictureTimeout, clearReviewState, dropUnwantedBurns, failPictures, landPictures, livePictureRender, sameBurnPlan, slidesToBurn,
  OLD_SERVICE_HEIGHT, PICTURES_ACCEPT_IN, PICTURES_FIT_NEEDS_NEW_SERVICE, PICTURES_STORY_NEEDS_NEW_SERVICE, PICTURES_FRAME_NEEDS_NEW_SERVICE, PICTURES_NEED_NEW_SERVICE, PICTURES_TEXT_CHANGED, type BurnItem,
} from "./picture-render-rules";
import { postFrameOf, isStoryFrame } from "./slide-frame";
import { livePrepares, PICTURES_ADDING } from "./slide-pictures";
import type { SlideTextBlock } from "./slide-text";
import { updateUploadedCut, type ReelCutRow } from "./stores/cloud";
import { inFirstReview } from "./stores/refusals";
import { isPictureKind, type CutScope, type ReelCutView, type UploadedCut } from "./stores/types";
import { colorHex, textPalette } from "./text-style";

const { mediaObjects, reelCuts } = schema;

/** Throws when the cut cannot be accepted now. */
function refuseAccept(c: UploadedCut, now: Date): void {
  if (!isPictureKind(c.kind)) throw new Error("cut not found");
  if (!inFirstReview(c.stage)) throw new Error("this cut is not waiting for review");
  if (livePictureRender(c, now)) throw new Error(PICTURES_ACCEPT_IN);
  if (livePrepares(c, now).length) throw new Error(PICTURES_ADDING);
}

/** The job's text: the colour name becomes its hex here, on the server. */
export const jobSlideText = (t: SlideTextBlock, brand?: string | null) => ({ value: t.text, x: t.x, y: t.y, sizePct: t.size, widthPct: t.width, color: colorHex(t.color, textPalette(brand)) });

/**
 * How a slide is framed in the job: `crop` only for a zoomed slide of the frame's shape (exactly as before, so an older
 * service still takes it); a whole picture of another shape always sends `crop` (centred at zoom 1 when it has no frame)
 * and `picture`, its clean size, so the crop is cut from the whole picture.
 */
export function jobSlideFrame(b: Pick<BurnItem, "frame" | "fit">): { crop?: { zoom: number; x: number; y: number }; picture?: { width: number; height: number } } {
  if (b.fit) return { crop: { zoom: b.frame?.zoom ?? 1, x: b.frame?.x ?? 0.5, y: b.frame?.y ?? 0.5 }, picture: { width: b.fit.width, height: b.fit.height } };
  return b.frame ? { crop: { zoom: b.frame.zoom, x: b.frame.x, y: b.frame.y } } : {};
}

/** Accept for a picture piece (extras were already refused). */
export async function acceptPictures(scope: CutScope, ref: string, row: ReelCutRow, ctx: { by: string; origin?: string | null; check?: (cut: UploadedCut) => void }, admin: boolean): Promise<ReelCutView> {
  refuseAccept(row.cut, new Date());
  const burn = slidesToBurn(row.cut);
  if (burn.length === 0) {
    return updateUploadedCut(scope, ref, (c) => {
      ctx.check?.(c);
      const now = new Date();
      clearPictureTimeout(c, now);
      refuseAccept(c, now);
      if (slidesToBurn(c).length) throw new Error(PICTURES_TEXT_CHANGED);
      dropUnwantedBurns(c);
      clearReviewState(c);
      c.stage = "final_review";
    }, admin);
  }
  return startPicturesRender(scope, ref, row, burn, ctx, admin);
}

async function startPicturesRender(scope: CutScope, ref: string, row: ReelCutRow, burn: BurnItem[], ctx: { by: string; origin?: string | null; check?: (cut: UploadedCut) => void }, admin: boolean): Promise<ReelCutView> {
  const target = renderTarget();
  const callbackUrl = renderCallbackUrl(ctx.origin);
  if (!target || !callbackUrl) throw new Error(RENDER_NOT_SET_UP);
  const room = await storageRoom(row.workspaceId);
  if (room.full) throw new Error("This organization is out of storage, so the text cannot be put on the pictures. Archive or delete files, then try again.");

  const jobId = randomUUID();
  const slides = burn.map((b) => {
    const slide = row.cut.slides!.find((s) => s.file === b.file)!;
    return { ...b, clean: slide.key, key: buildReelSlideKey({ workspaceId: row.workspaceId, rowId: row.id, version: row.version, uploadId: jobId, file: b.file }) };
  });
  const job: PicturesJob = {
    kind: "pictures",
    jobId,
    height: postFrameOf(row.cut).height,
    // `crop` is sent only for a zoomed or fitted slide, `text` only for one with words: a slide needs at least one.
    slides: slides.map((s) => ({ url: presignGet(s.clean, RENDER_LINK_SECONDS), ...(s.text ? { text: jobSlideText(s.text, scope.slug) } : {}), ...jobSlideFrame(s), output: { url: presignPut(s.key, RENDER_LINK_SECONDS), contentType: "image/jpeg" } })),
    callbackUrl,
  };

  const recorded = await updateUploadedCut(scope, ref, (c) => {
    ctx.check?.(c);
    const at = new Date();
    clearPictureTimeout(c, at);
    refuseAccept(c, at);
    if (!sameBurnPlan(slidesToBurn(c), burn)) throw new Error(PICTURES_TEXT_CHANGED);
    if (slides.some((s) => c.slides?.find((x) => x.file === s.file)?.key !== s.clean) || postFrameOf(c).height !== job.height) throw new Error(PICTURES_TEXT_CHANGED);
    dropUnwantedBurns(c);
    clearReviewState(c);
    c.pictureRender = { jobId, requestedAt: at.toISOString(), by: ctx.by, slides: slides.map((s) => ({ file: s.file, key: s.key, ...(s.text ? { text: s.text } : {}), ...(s.frame ? { frame: s.frame } : {}), ...(s.fit ? { fitted: true as const } : {}) })) };
  }, admin);

  const sent = await postRenderJob(target, job);
  if (sent.ok) return recorded;
  await updateUploadedCut(scope, ref, (c) => {
    if (c.pictureRender?.jobId === jobId) c.pictureRender = null;
  }, admin).catch(() => undefined);
  // A render service from before pictures existed refuses the kind it does not know; one from before the zoom
  // refuses a zoomed slide that has no text (it still wanted "text"), and takes one that has text without zooming it
  // (the callback tells: applyPicturesResult).
  if (OLD_SERVICE_HEIGHT.test(sent.error)) throw new Error(PICTURES_STORY_NEEDS_NEW_SERVICE);
  if (burn.some((b) => (b.frame || b.fit) && !b.text) && /needs "text"/.test(sent.error)) throw new Error(burn.some((b) => b.fit) ? PICTURES_FIT_NEEDS_NEW_SERVICE : PICTURES_FRAME_NEEDS_NEW_SERVICE);
  throw new Error(refusedAsOldService(sent.error) ? PICTURES_NEED_NEW_SERVICE : sent.error);
}

/** The row whose picture render in flight is this job (any brand: the job id is the only thing a callback names). */
const picturesJobIs = (jobId: string) => sql`${reelCuts.cut} -> 'pictureRender' ->> 'jobId' = ${jobId}`;

/** The render service's (already signature-checked) answer to a pictures job. Applied once; anything else is acknowledged and ignored. */
export async function applyPicturesResult(r: PicturesCallback): Promise<{ status: number; body: Record<string, unknown> }> {
  const jobId = r.jobId.toLowerCase();
  const ignored = { status: 200, body: { applied: false, reason: "unknown or superseded job" } };
  const [row] = await db.select({ id: reelCuts.id, cut: reelCuts.cut }).from(reelCuts).where(and(picturesJobIs(jobId), eq(reelCuts.status, "ready"))).limit(1);
  const render = row?.cut.pictureRender;
  if (!row || render?.jobId !== jobId) return ignored;

  let failure: string | null = r.ok ? null : r.error?.trim() ? `The text could not be put on your pictures (${r.error.trim().replace(/\.$/, "")}).` : "The text could not be put on your pictures.";
  const sizes = new Map<string, number>();
  if (r.ok) {
    if (r.pictures.length !== render.slides.length) failure = "The text could not be put on your pictures: some pictures did not come back.";
    else {
      for (let i = 0; i < render.slides.length && failure === null; i++) {
        const head = await headObject(render.slides[i].key);
        if (!head || head.size === 0 || head.size !== r.pictures[i].sizeBytes || r.pictures[i].width !== 1080) failure = "The text could not be put on your pictures: a picture did not arrive whole.";
        else if (head.size > STORY_MAX_PICTURE_BYTES && isStoryFrame(postFrameOf(row.cut))) failure = STORY_PICTURE_TOO_BIG;
        else sizes.set(render.slides[i].file, head.size);
      }
    }
  }
  // A render service from before the zoom drops `crop` and answers without `cropped`: the copy is unzoomed, so it must not land.
  // One from before whole pictures drops `picture` and answers without `fitted`: the copy was cropped from the centre, so it must not land either.
  if (r.ok && failure === null && render.slides.some((s, i) => s.frame && r.pictures[i].cropped !== true)) failure = PICTURES_FRAME_NEEDS_NEW_SERVICE;
  if (r.ok && failure === null && render.slides.some((s, i) => s.fitted && r.pictures[i].fitted !== true)) failure = PICTURES_FIT_NEEDS_NEW_SERVICE;
  const compute = r.computeSeconds ?? null;

  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(reelCuts).where(and(eq(reelCuts.id, row.id), eq(reelCuts.status, "ready"))).for("update");
    if (!locked || locked.cut.pictureRender?.jobId !== jobId) return ignored;
    const now = new Date();
    if (failure !== null || !r.ok) {
      const cut = failPictures(locked.cut, failure ?? "The text could not be put on your pictures.", compute, now);
      cut.updatedAt = now.toISOString();
      await tx.update(reelCuts).set({ cut, updatedAt: now }).where(eq(reelCuts.id, locked.id));
      return { status: 200, body: { applied: true, rendered: false } };
    }
    const media = await tx
      .insert(mediaObjects)
      .values(render.slides.map((s) => ({
        workspaceId: locked.workspaceId,
        brandId: locked.brandId,
        kind: "preview" as const,
        r2Key: s.key,
        filename: `${locked.cutId}-v${locked.version}-text-${s.file}`,
        contentType: "image/jpeg",
        sizeBytes: sizes.get(s.file)!,
        status: "ready" as const,
        uploadedBy: render.by,
      })))
      .returning({ id: mediaObjects.id });
    const outputs = new Map(render.slides.map((s, i) => [s.file, { sizeBytes: sizes.get(s.file)!, mediaId: media[i]?.id ?? null }]));
    const cut = landPictures(locked.cut, outputs, compute, now);
    cut.updatedAt = now.toISOString();
    await tx.update(reelCuts).set({ cut, updatedAt: now }).where(eq(reelCuts.id, locked.id));
    return { status: 200, body: { applied: true, rendered: true } };
  });
}
