/**
 * Database and file work shared by the owner's command-line tools (scripts/reel-sync.ts,
 * scripts/migrate-local-review.ts): finding a job's rows, creating a row for a cut made on this machine, and
 * applying a planned change under the row lock. The decisions are in ./sync-plan.ts and ./migrate-plan.ts.
 * Nothing here checks a signed-in user: these run on the owner's machine with the database's own credentials.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { buildReelCutKey } from "@/lib/storage/keys";
import { putObjectFile } from "@/lib/storage/r2";
import { resolveInCuts, type ReelCut } from "./store";
import type { ReelCutRow } from "./stores/cloud";
import { pushLocalFile, type CloudFileResult } from "./stores/cloud-file";
import { stampOf } from "./stores/local-files";
import type { CutScope, CutVersion, ReelCutStatus, UploadedCut } from "./stores/types";

const { brands, mediaObjects, reelCuts, workspaceMembers } = schema;

export interface OwnerScope extends CutScope {
  /** The workspace owner: whoever new rows and files are filed under. */
  ownerId: string;
}

/** The brand a manifest names (by slug) and its workspace's owner. Throws a plain sentence when it cannot be told. */
export async function ownerScopeBySlug(slug: string): Promise<OwnerScope> {
  const found = await db.select({ id: brands.id, workspaceId: brands.workspaceId }).from(brands).where(eq(brands.slug, slug)).limit(2);
  if (found.length === 0) throw new Error(`no brand with slug "${slug}"`);
  if (found.length > 1) throw new Error(`more than one brand has the slug "${slug}"`);
  const [brand] = found;
  const [owner] = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, brand.workspaceId), inArray(workspaceMembers.role, ["organization_admin", "owner"])))
    .orderBy(workspaceMembers.createdAt)
    .limit(1);
  if (!owner) throw new Error(`the workspace of brand "${slug}" has no owner in workspace_members`);
  return { workspaceId: brand.workspaceId, brandId: brand.id, slug, ownerId: owner.userId };
}

/** Every row of one brand's job, any status, by cut id. */
export async function rowsOfJob(scope: Pick<CutScope, "brandId" | "workspaceId">, job: string): Promise<Map<string, ReelCutRow>> {
  const rows = await db
    .select()
    .from(reelCuts)
    .where(and(eq(reelCuts.brandId, scope.brandId), eq(reelCuts.workspaceId, scope.workspaceId), eq(reelCuts.job, job)));
  return new Map(rows.map((r) => [r.cutId, r]));
}

export interface LocalRow {
  row: ReelCutRow;
  slug: string;
}

/** Rows that carry local files (in review or deleted), with their brand's slug: what `pull` writes back. */
export async function localRows(job?: string): Promise<LocalRow[]> {
  const rows = await db
    .select({ row: reelCuts, slug: brands.slug })
    .from(reelCuts)
    .innerJoin(brands, eq(brands.id, reelCuts.brandId))
    .where(and(inArray(reelCuts.status, ["ready", "deleted"]), ...(job ? [eq(reelCuts.job, job)] : [])))
    .orderBy(reelCuts.createdAt);
  return rows.filter((r) => r.row.cut.local);
}

/** Sizes of stored files by key (media_objects), for telling whether a cloud copy is a given local file. */
export async function sizesOfKeys(keys: string[]): Promise<Map<string, number>> {
  const wanted = [...new Set(keys.filter(Boolean))];
  if (wanted.length === 0) return new Map();
  const rows = await db.select({ key: mediaObjects.r2Key, size: mediaObjects.sizeBytes }).from(mediaObjects).where(inArray(mediaObjects.r2Key, wanted));
  return new Map(rows.map((r) => [r.key, Number(r.size)]));
}

/**
 * A new row for a cut made on this machine: its preview is uploaded first (so the row never shows without a
 * file), then the row and its media_objects row are written; a finished file different from the preview is
 * uploaded after. `cut` is the stored cut with `local` paths set (preview key empty).
 */
export async function createLocalRow(scope: OwnerScope, job: string, cut: UploadedCut): Promise<{ ref: string; final?: CloudFileResult }> {
  const relative = cut.local?.preview;
  if (!relative) throw new Error("no preview file named");
  const full = resolveInCuts(job, relative);
  const stamp = await stampOf(full);
  if (!stamp || stamp.size === 0) throw new Error(`preview file missing: ${relative}`);
  const id = randomUUID();
  const key = buildReelCutKey({ workspaceId: scope.workspaceId, rowId: id, version: 1 });
  await putObjectFile(key, full, "video/mp4");
  await db.transaction(async (tx) => {
    const [media] = await tx
      .insert(mediaObjects)
      .values({ workspaceId: scope.workspaceId, brandId: scope.brandId, kind: "preview", r2Key: key, filename: `${cut.id}-v1.mp4`, contentType: "video/mp4", sizeBytes: stamp.size, status: "ready", uploadedBy: scope.ownerId })
      .returning({ id: mediaObjects.id });
    const stored: UploadedCut = { ...cut, preview: key, mediaId: media.id, local: { ...cut.local, uploaded: { preview: { path: relative, ...stamp } } }, updatedAt: cut.updatedAt ?? new Date().toISOString() };
    delete stored.final;
    const inserted = await tx
      .insert(reelCuts)
      .values({ id, workspaceId: scope.workspaceId, brandId: scope.brandId, job, cutId: cut.id, cut: stored, version: 1, status: "ready", uploadedBy: scope.ownerId })
      .onConflictDoNothing({ target: [reelCuts.brandId, reelCuts.job, reelCuts.cutId] })
      .returning({ id: reelCuts.id });
    if (inserted.length === 0) throw new Error("a row for this cut was made meanwhile; run again");
  });
  const finalPath = cut.local?.final;
  if (!finalPath) return { ref: id };
  if (finalPath === relative) {
    // The same file: the row's final is the preview key.
    await setRowCut(scope, id, (c) => { c.final = c.preview; c.local = { ...c.local, uploaded: { ...c.local?.uploaded, final: c.local?.uploaded?.preview } }; });
    return { ref: id };
  }
  return { ref: id, final: await pushLocalFile(scope, id, "final") };
}

/** What a change to a row asks for besides editing the cut in place. */
export interface RowChange {
  /** A whole new stored cut, instead of the one edited in place. */
  cut?: UploadedCut;
  /** The row's new status. */
  status?: ReelCutStatus;
  /** A key the row no longer uses: it goes to the row's history. */
  droppedKey?: string;
}

/**
 * Changes one row under its lock. `change` edits the stored cut in place (or returns a new one) and may ask for a
 * new status; returning null leaves the row alone.
 */
export async function setRowCut(
  scope: Pick<CutScope, "brandId" | "workspaceId">,
  ref: string,
  change: (cut: UploadedCut, row: ReelCutRow) => void | RowChange | null,
  opts: { touch?: boolean } = {},
): Promise<ReelCutRow | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(reelCuts).where(and(eq(reelCuts.id, ref), eq(reelCuts.brandId, scope.brandId), eq(reelCuts.workspaceId, scope.workspaceId))).for("update");
    if (!row) throw new Error("cut not found");
    let cut: UploadedCut = structuredClone(row.cut);
    const extra = change(cut, row);
    if (extra === null) return null;
    if (extra?.cut) cut = extra.cut;
    const history: CutVersion[] = [...row.history];
    if (extra?.droppedKey) history.push({ version: row.version, key: extra.droppedKey, mediaId: null, replacedAt: new Date().toISOString() });
    const now = new Date();
    if (opts.touch !== false) cut.updatedAt = now.toISOString();
    const [saved] = await tx
      .update(reelCuts)
      .set({ cut, history, ...(extra?.status ? { status: extra.status } : {}), ...(opts.touch !== false ? { updatedAt: now } : {}) })
      .where(eq(reelCuts.id, row.id))
      .returning();
    return saved;
  });
}

/** A manifest cut's file stamps (null for a file that is not named or not there). */
export async function stampsOf(job: string, cut: Pick<ReelCut, "preview" | "final">): Promise<{ preview: Awaited<ReturnType<typeof stampOf>>; final: Awaited<ReturnType<typeof stampOf>> }> {
  const at = async (p: string | undefined) => {
    if (!p) return null;
    try {
      return await stampOf(resolveInCuts(job, p));
    } catch {
      return null;
    }
  };
  return { preview: await at(cut.preview), final: await at(cut.final) };
}
