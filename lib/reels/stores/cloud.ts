/**
 * Cuts in review (`reel_cuts` rows) as the review pages see them. Every cut is a row, whether a teammate
 * uploaded it through the connector or it was made on the owner's machine (`cut.local`).
 *
 * Every function takes the scope the caller was checked against (the row's brand, through
 * `requireOwned(reelCuts, ref)` or `requireBrandBySlug`) and filters every query by that brand AND its
 * workspace, so a row of another brand or workspace reads as missing. Changes run in a transaction that
 * locks the row (`SELECT ... FOR UPDATE`): on serverless there is no in-process queue, and two saves close
 * together must not overwrite each other.
 *
 * Views never carry storage keys or paths: `preview` and `final` become the words "preview" and "final",
 * and what the cut offers on this server is a set of flags (./local-files.ts). `admin` is whether the caller
 * passes `requireLocalReels()`; it decides whether the local files count. A cut with cloud clips offers voice-over and
 * opening text without local files when cloud rendering is set up (`cloudExtras`); otherwise `extrasNote` says why not.
 */
import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ReelCut, ReelStage } from "@/lib/reels/store";
import { webCopyStatuses, type WebCopyStatus } from "@/lib/assets/web-copy";
import { renderTarget, RENDER_NOT_SET_UP } from "@/lib/media/render-worker";
import { captionStyleOf, captionWindows, resolveCaptions, sameCaptions } from "@/lib/reels/captions";
import { acceptFinishing, burnedTextOf, hasCloudClips, liveRender, renderState, toClip } from "@/lib/reels/cloud-clips";
import { placementOf } from "@/lib/reels/hook-placement";
import { pictureRenderState } from "@/lib/reels/picture-render-rules";
import { preparingView, slideStamp } from "@/lib/reels/slide-pictures";
import { postedKey } from "@/lib/reels/slide-order";
import { postFrameOf } from "@/lib/reels/slide-frame";
import { presignGet } from "@/lib/storage/r2";
import { brandTextPalette } from "@/lib/reels/brand-text-color";
import { HOUSE_PALETTE, hookStyleOf, type TextPalette } from "@/lib/reels/text-style";
import { NO_LOCAL, capabilityOf, type Capability } from "./local-files";
import { NO_CLIP_LIST_EXTRAS } from "./refusals";
import { SLIDE_FILE, THUMB_FILE, isPictureKind, type CaptionsView, type CutScope, type MediaFile, type ReelCutView, type UploadedCut } from "./types";

const { posts, reelCuts } = schema;

export type ReelCutRow = typeof reelCuts.$inferSelect;
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** How long a link to a cut's video works. Minted per request, never stored. */
export const MEDIA_LINK_SECONDS = 10 * 60;

/** The row, if it belongs to this scope's brand and workspace. */
export const inScope = (scope: Pick<CutScope, "brandId" | "workspaceId">, ref: string): SQL =>
  and(eq(reelCuts.id, ref), eq(reelCuts.brandId, scope.brandId), eq(reelCuts.workspaceId, scope.workspaceId))!;

const inReview = (scope: Pick<CutScope, "brandId" | "workspaceId">, ref: string): SQL => and(inScope(scope, ref), eq(reelCuts.status, "ready"))!;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a post on the calendar says about a scheduled cut: still scheduled, posted, or gone (taken off the calendar). */
export type PostState = "scheduled" | "posted" | "gone";

export async function postStates(brandId: string, postIds: string[], tx: Tx | typeof db = db): Promise<Map<string, PostState>> {
  const ids = [...new Set(postIds.filter(Boolean))];
  const out = new Map<string, PostState>(ids.map((id) => [id, "gone"]));
  // A post id copied by hand into review.json may not be a uuid: it names no post, so it reads as gone.
  const valid = ids.filter((id) => UUID.test(id));
  if (valid.length === 0) return out;
  const rows = await tx.select({ id: posts.id, status: posts.status }).from(posts).where(and(inArray(posts.id, valid), eq(posts.brandId, brandId)));
  for (const r of rows) out.set(r.id, r.status === "published" ? "posted" : "scheduled");
  return out;
}

/**
 * Where a cut really stands. A scheduled cut whose post has gone out is posted; one whose post was taken off
 * the calendar is back in Final review.
 */
export function effectiveStage(cut: Pick<ReelCut, "stage" | "postId">, states: Map<string, PostState>): ReelStage {
  if (cut.stage !== "scheduled" || !cut.postId) return cut.stage;
  const state = states.get(cut.postId) ?? "gone";
  return state === "posted" ? "posted" : state === "gone" ? "final_review" : "scheduled";
}

/** The library assets a cloud-clips cut plays (none for other cuts). */
const cloudAssetIds = (row: ReelCutRow): string[] => (hasCloudClips(row.cut) ? [...new Set(row.cut.clips!.list.map((c) => c.assetId.toLowerCase()))] : []);

/** Why a video offers no voice-over or opening text here (null when it does, and for picture pieces). */
function extrasNoteOf(cut: UploadedCut, cap: Capability, cloudExtras: boolean): string | null {
  if (cap.local || cloudExtras || isPictureKind(cut.kind)) return null;
  if (!hasCloudClips(cut)) return NO_CLIP_LIST_EXTRAS;
  return `${RENDER_NOT_SET_UP} Voice-over and opening text need it, so send the cut back with a note instead.`;
}

/**
 * The captions as the browser needs them: the stored lines (asset ids and source seconds are not secret: the clip
 * editor already gets both), where each line shows in the current video, and whether the video already has exactly
 * these burned in. Null for a cut without captions.
 */
export function captionsView(cut: UploadedCut, palette: TextPalette = HOUSE_PALETTE): CaptionsView | null {
  const c = cut.captions;
  if (!c?.lines.length || !hasCloudClips(cut)) return null;
  const list = cut.clips!.list;
  return {
    on: c.on,
    style: captionStyleOf(c.style, palette),
    lines: c.lines,
    windows: captionWindows(c.lines, list),
    burned: Boolean(cut.clips?.burnedCaptions) && sameCaptions(resolveCaptions(c, list, palette), cut.clips!.burnedCaptions),
  };
}

/**
 * The view of a row for the browser: no storage keys, no paths, no internal fields. `copies` is the web copy status of
 * the assets a cloud-clips cut uses (missing means not ready).
 */
export function toView(row: ReelCutRow, slug: string, stage?: ReelStage, cap: Capability = NO_LOCAL, copies?: Map<string, WebCopyStatus>, palette: TextPalette = HOUSE_PALETTE): ReelCutView {
  const {
    preview: _preview, final, mediaId: _mediaId, finalMediaId: _finalMediaId, music: _music, local, cloudStale, clips: cloud, kind, slides, thumb: _thumb, captions: _captions,
    slideText, slideFrame, postFrame, pictureRender: _pictureRender, lastPictureRender: _lastPictureRender, pictureUploads: _uploads, slidePrepares: _prepares, lastSlidePrepare: _lastPrepare, ...rest
  } = row.cut;
  const cloudClips = hasCloudClips(row.cut);
  const picture = isPictureKind(kind);
  const preparing = cloudAssetIds(row).filter((id) => copies?.get(id) !== "ready").length;
  const now = new Date();
  // A picture piece "renders" while its text is put on the pictures (lib/reels/picture-render.ts).
  const render = cloudClips ? renderState(row.cut, now) : picture ? pictureRenderState(row.cut, now) : { rendering: null, renderError: null };
  const live = cloudClips ? liveRender(row.cut, now) : null;
  const cloudExtras = cloudClips && !isPictureKind(kind) && Boolean(row.cut.preview) && renderTarget() !== null;
  const edited = Boolean(local?.original) || Boolean(cloud?.original);
  // A clip edit re-renders without the editor's text (so `edited` hides it), unless a cloud render burned it in (`clips.burned`).
  const textBurned = cloud?.burned ? Boolean(cloud.burned.value) && cloud.burned.value === row.cut.hookBurned : !edited && Boolean(row.cut.hookBurned);
  // The text in the picture as Accept compares it: a cloud cut's recorded burn, else the stored settings of a local cut's.
  const burnedText = !textBurned ? null : cloudClips || cloud?.burned ? burnedTextOf(row.cut) : { value: row.cut.hookBurned!, ...placementOf(row.cut, row.cut.seconds), ...hookStyleOf(row.cut, palette) };
  // Rows written before the local attachment existed may still carry these as top-level paths.
  const legacy = rest as Record<string, unknown>;
  delete legacy.edl;
  delete legacy.original;
  delete legacy.voiceover;
  const view: ReelCutView = {
    ...rest,
    id: row.cutId,
    preview: "preview",
    kind: kind ?? "video",
    slides: (slides ?? []).map((s) => s.file),
    slideText: picture ? { ...(slideText ?? {}) } : {},
    slideFrame: picture ? { ...(slideFrame ?? {}) } : {},
    slideSize: picture && slides?.[0] ? postFrameOf({ postFrame, slides }) : null,
    ...(picture ? { pictureSizes: Object.fromEntries((slides ?? []).map((s) => [s.file, { width: s.width, height: s.height }])), burnedSlides: (slides ?? []).filter((s) => s.burned).map((s) => s.file) } : {}),
    ...(picture ? { slideStamps: Object.fromEntries((slides ?? []).map((s) => [s.file, slideStamp(s)])), ...preparingView(row.cut, now) } : {}),
    ...(final ? { final: "final" } : {}),
    stage: stage ?? row.cut.stage,
    job: row.job,
    brand: slug,
    ref: row.id,
    version: row.version,
    local: cap.local,
    clips: cap.clips || cloudClips,
    cloudClips,
    cloudExtras,
    extrasNote: extrasNoteOf(row.cut, cap, cloudExtras),
    textBurned,
    burnedText,
    burnedCaptions: cloud?.burnedCaptions ?? null,
    graded: Boolean(cloud?.list?.some((c) => c.lut)),
    captions: captionsView(row.cut, palette),
    textColor: palette.fallback,
    rendering: render.rendering,
    finishing: cloudClips && acceptFinishing(row.cut, now),
    // The shots and burned-in extras of the render in flight: asset ids and timings only (keys stay on the row).
    pendingClips: live ? live.list.map(toClip) : null,
    pendingEdit: live ? { text: live.text ?? null, captions: live.captions ?? null, accept: Boolean(live.accept) } : null,
    cloudSound: cloudClips ? { bed: Boolean(cloud?.bed), voice: Boolean(live ? live.voice : cloud?.voice) } : null,
    renderError: render.renderError,
    clipsReady: preparing === 0,
    clipsPreparing: preparing,
    edited,
    recorded: Boolean(local?.voiceover) || Boolean(cloud?.voice),
    localOrigin: Boolean(local),
    cloudStale: Boolean(cloudStale?.preview || cloudStale?.final),
    updatedAt: row.updatedAt.toISOString(),
  };
  if (view.stage === "final_review" && row.cut.stage === "scheduled") {
    delete view.scheduledFor;
    delete view.postId;
    delete view.platform;
  }
  return view;
}

/** The web copy status of every asset these rows' cloud clips use (one query; rows of one brand). */
async function copiesOf(rows: ReelCutRow[]): Promise<Map<string, WebCopyStatus>> {
  const ids = [...new Set(rows.flatMap(cloudAssetIds))];
  if (ids.length === 0) return new Map();
  return webCopyStatuses(ids, { workspaceId: rows[0].workspaceId, brandId: rows[0].brandId });
}

/** The view with this server's capability for the caller. */
export async function viewOf(row: ReelCutRow, slug: string, admin: boolean, stage?: ReelStage, seen?: Map<string, Promise<boolean>>, copies?: Map<string, WebCopyStatus>, palette?: TextPalette): Promise<ReelCutView> {
  return toView(row, slug, stage, await capabilityOf(row, admin, seen), copies ?? (await copiesOf([row])), palette ?? (await brandTextPalette(row.brandId, slug)));
}

/** If the cut's post was taken off the calendar, put it back in Final review (inside the caller's transaction). */
export async function settleSchedule(tx: Tx, brandId: string, cut: UploadedCut): Promise<void> {
  if (cut.stage !== "scheduled" || !cut.postId) return;
  const stage = effectiveStage(cut, await postStates(brandId, [cut.postId], tx));
  if (stage !== "final_review") return;
  cut.stage = "final_review";
  delete cut.postId;
  delete cut.scheduledFor;
  delete cut.platform;
}

export async function listUploadedCuts(scope: CutScope, admin = false): Promise<ReelCutView[]> {
  const rows = await db
    .select()
    .from(reelCuts)
    .where(and(eq(reelCuts.brandId, scope.brandId), eq(reelCuts.workspaceId, scope.workspaceId), eq(reelCuts.status, "ready")))
    .orderBy(desc(reelCuts.updatedAt))
    .limit(500);
  const states = await postStates(scope.brandId, rows.map((r) => r.cut.postId ?? ""));
  const seen = new Map<string, Promise<boolean>>();
  const copies = await copiesOf(rows);
  const palette = await brandTextPalette(scope.brandId, scope.slug);
  return Promise.all(rows.map((r) => viewOf(r, scope.slug, admin, effectiveStage(r.cut, states), seen, copies, palette)));
}

export async function getUploadedRow(scope: Pick<CutScope, "brandId" | "workspaceId">, ref: string): Promise<ReelCutRow | null> {
  const [row] = await db.select().from(reelCuts).where(inReview(scope, ref)).limit(1);
  return row ?? null;
}

export async function getUploadedCut(scope: CutScope, ref: string, admin = false): Promise<ReelCutView | null> {
  const row = await getUploadedRow(scope, ref);
  if (!row) return null;
  return viewOf(row, scope.slug, admin, effectiveStage(row.cut, await postStates(scope.brandId, [row.cut.postId ?? ""])));
}

/**
 * Changes one cut under a row lock. `change` sees the stored cut (keys and local paths included), the row,
 * and what the cut offers on this server; it may throw to refuse. A cut whose post was taken off the calendar
 * is put back in Final review first.
 */
export async function updateUploadedCut(
  scope: CutScope,
  ref: string,
  change: (cut: UploadedCut, row: ReelCutRow, cap: Capability) => void | Promise<void>,
  admin = false,
): Promise<ReelCutView> {
  const saved = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(reelCuts).where(inReview(scope, ref)).for("update");
    if (!row) throw new Error("cut not found");
    const cut: UploadedCut = structuredClone(row.cut);
    await settleSchedule(tx, scope.brandId, cut);
    await change(cut, row, await capabilityOf(row, admin));
    const now = new Date();
    cut.updatedAt = now.toISOString();
    const [out] = await tx.update(reelCuts).set({ cut, updatedAt: now }).where(eq(reelCuts.id, row.id)).returning();
    return out;
  });
  return viewOf(saved, scope.slug, admin);
}

/** Takes a cut out of review. Nothing is erased: the row is marked deleted and its files stay where they are. */
export async function removeUploadedCut(scope: CutScope, ref: string, allowed: readonly ReelStage[]): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(reelCuts).where(inReview(scope, ref)).for("update");
    if (!row) throw new Error("cut not found");
    if (!allowed.includes(row.cut.stage)) throw new Error("this cut is not waiting for review");
    await tx.update(reelCuts).set({ status: "deleted", updatedAt: new Date() }).where(eq(reelCuts.id, row.id));
  });
}

/** Whether `file` names a picture of a picture piece (slide-01.jpg ... slide-10.jpg or thumb.jpg), as opposed to a video file. */
export const isPictureFile = (file: string): boolean => SLIDE_FILE.test(file) || file === THUMB_FILE;

/**
 * A short-lived link to the cut's preview or finished file on R2; null when the cut has no such file. For a picture
 * piece `file` may also be one of its slide names or `thumb.jpg`: the key is read from the row's own `slides` /
 * `thumb`, never built from the request, so a name the row does not have (and any picture name on a video row) is null.
 * A slide is its copy with the text burned in when it has one (what Final review shows and what posts); `clean` asks
 * for the picture as uploaded, which Review and edit draws the text over.
 */
export async function uploadedMediaUrl(scope: CutScope, ref: string, file: MediaFile | string, opts: { clean?: boolean; downloadAs?: string } = {}): Promise<string | null> {
  const row = await getUploadedRow(scope, ref);
  if (!row) return null;
  // A plain view link is signed exactly as before; only a download carries a name.
  const link = (key: string) => (opts.downloadAs ? presignGet(key, MEDIA_LINK_SECONDS, { downloadAs: opts.downloadAs }) : presignGet(key, MEDIA_LINK_SECONDS));
  if (isPictureFile(file)) {
    if (!isPictureKind(row.cut.kind)) return null;
    const slide = row.cut.slides?.find((s) => s.file === file);
    const key = file === THUMB_FILE ? row.cut.thumb?.key : slide && (opts.clean ? slide.key : postedKey(slide));
    return key ? link(key) : null;
  }
  const key = file === "final" ? row.cut.final : file === "preview" ? row.cut.preview : undefined;
  return key ? link(key) : null;
}
