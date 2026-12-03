/**
 * Uploaded cuts (`reel_cuts` rows) as the review pages see them.
 *
 * Every function takes the scope the caller was checked against (the row's brand, through
 * `requireOwned(reelCuts, ref)` or `requireBrandBySlug`) and filters every query by that brand AND its
 * workspace, so a row of another brand or workspace reads as missing. Changes run in a transaction that
 * locks the row (`SELECT ... FOR UPDATE`): on serverless there is no in-process queue, and two saves close
 * together must not overwrite each other.
 *
 * Views never carry storage keys: `preview` and `final` become the words "preview" and "final", which
 * `mediaUrl` turns into a short presigned link per request.
 */
import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ReelCut, ReelStage } from "@/lib/reels/store";
import { presignGet } from "@/lib/storage/r2";
import type { CutScope, MediaFile, ReelCutView, ReelStore, UploadedCut } from "./types";

const { posts, reelCuts } = schema;

export type ReelCutRow = typeof reelCuts.$inferSelect;
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** How long a link to an uploaded cut's video works. Minted per request, never stored. */
export const MEDIA_LINK_SECONDS = 10 * 60;

/** The row, if it belongs to this scope's brand and workspace. */
export const inScope = (scope: Pick<CutScope, "brandId" | "workspaceId">, ref: string): SQL =>
  and(eq(reelCuts.id, ref), eq(reelCuts.brandId, scope.brandId), eq(reelCuts.workspaceId, scope.workspaceId))!;

const inReview = (scope: Pick<CutScope, "brandId" | "workspaceId">, ref: string): SQL => and(inScope(scope, ref), eq(reelCuts.status, "ready"))!;

/** What a post on the calendar says about a scheduled cut: still scheduled, posted, or gone (taken off the calendar). */
export type PostState = "scheduled" | "posted" | "gone";

export async function postStates(brandId: string, postIds: string[], tx: Tx | typeof db = db): Promise<Map<string, PostState>> {
  const ids = [...new Set(postIds.filter(Boolean))];
  const out = new Map<string, PostState>(ids.map((id) => [id, "gone"]));
  if (ids.length === 0) return out;
  const rows = await tx.select({ id: posts.id, status: posts.status }).from(posts).where(and(inArray(posts.id, ids), eq(posts.brandId, brandId)));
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

/** The view of a row for the browser: no storage keys, no internal fields. */
export function toView(row: ReelCutRow, slug: string, stage?: ReelStage): ReelCutView {
  const { preview: _preview, final, mediaId: _mediaId, music: _music, edl: _edl, original: _original, voiceover: _voiceover, ...rest } = row.cut;
  const view: ReelCutView = {
    ...rest,
    id: row.cutId,
    preview: "preview",
    ...(final ? { final: "final" } : {}),
    stage: stage ?? row.cut.stage,
    job: row.job,
    brand: slug,
    source: "uploaded",
    ref: row.id,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
  if (view.stage === "final_review" && row.cut.stage === "scheduled") {
    delete view.scheduledFor;
    delete view.postId;
  }
  return view;
}

/** If the cut's post was taken off the calendar, put it back in Final review (inside the caller's transaction). */
export async function settleSchedule(tx: Tx, brandId: string, cut: UploadedCut): Promise<void> {
  if (cut.stage !== "scheduled" || !cut.postId) return;
  const stage = effectiveStage(cut, await postStates(brandId, [cut.postId], tx));
  if (stage !== "final_review") return;
  cut.stage = "final_review";
  delete cut.postId;
  delete cut.scheduledFor;
}

export async function listUploadedCuts(scope: CutScope): Promise<ReelCutView[]> {
  const rows = await db
    .select()
    .from(reelCuts)
    .where(and(eq(reelCuts.brandId, scope.brandId), eq(reelCuts.workspaceId, scope.workspaceId), eq(reelCuts.status, "ready")))
    .orderBy(desc(reelCuts.updatedAt))
    .limit(500);
  const states = await postStates(scope.brandId, rows.map((r) => r.cut.postId ?? ""));
  return rows.map((r) => toView(r, scope.slug, effectiveStage(r.cut, states)));
}

export async function getUploadedRow(scope: Pick<CutScope, "brandId" | "workspaceId">, ref: string): Promise<ReelCutRow | null> {
  const [row] = await db.select().from(reelCuts).where(inReview(scope, ref)).limit(1);
  return row ?? null;
}

export async function getUploadedCut(scope: CutScope, ref: string): Promise<ReelCutView | null> {
  const row = await getUploadedRow(scope, ref);
  if (!row) return null;
  return toView(row, scope.slug, effectiveStage(row.cut, await postStates(scope.brandId, [row.cut.postId ?? ""])));
}

/**
 * Changes one uploaded cut under a row lock. `change` sees the stored cut (keys included) and may throw to refuse.
 * A cut whose post was taken off the calendar is put back in Final review first.
 */
export async function updateUploadedCut(scope: CutScope, ref: string, change: (cut: UploadedCut, row: ReelCutRow) => void | Promise<void>): Promise<ReelCutView> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(reelCuts).where(inReview(scope, ref)).for("update");
    if (!row) throw new Error("cut not found");
    const cut: UploadedCut = structuredClone(row.cut);
    await settleSchedule(tx, scope.brandId, cut);
    await change(cut, row);
    const now = new Date();
    cut.updatedAt = now.toISOString();
    const [saved] = await tx.update(reelCuts).set({ cut, updatedAt: now }).where(eq(reelCuts.id, row.id)).returning();
    return toView(saved, scope.slug);
  });
}

/** Takes an uploaded cut out of review. Nothing is erased: the row is marked deleted and its files stay on R2. */
export async function removeUploadedCut(scope: CutScope, ref: string, allowed: readonly ReelStage[]): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(reelCuts).where(inReview(scope, ref)).for("update");
    if (!row) throw new Error("cut not found");
    if (!allowed.includes(row.cut.stage)) throw new Error("this cut is not waiting for review");
    await tx.update(reelCuts).set({ status: "deleted", updatedAt: new Date() }).where(eq(reelCuts.id, row.id));
  });
}

/** A short-lived link to the cut's preview or finished file; null when the cut has no such file. */
export async function uploadedMediaUrl(scope: CutScope, ref: string, file: MediaFile): Promise<string | null> {
  const row = await getUploadedRow(scope, ref);
  const key = file === "final" ? row?.cut.final : row?.cut.preview;
  return key ? presignGet(key, MEDIA_LINK_SECONDS) : null;
}

export const cloudStore: ReelStore = {
  list: listUploadedCuts,
  get: getUploadedCut,
  update: (scope, ref, change) => updateUploadedCut(scope, ref, (cut) => change(cut)),
  remove: removeUploadedCut,
  mediaUrl: uploadedMediaUrl,
};
