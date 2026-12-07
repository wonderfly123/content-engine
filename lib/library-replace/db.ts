/**
 * The database side of replacing library originals: reads inside one brand of one workspace (an id of another brand or
 * workspace is simply not found), the swap itself in one transaction, undo, and the follow-up marks. Server connection
 * only (scripts); no route uses this.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ActiveSwap, AssetFacts, DbFacts } from "./plan";

const { assets, brands, assetReplacedFiles: swaps } = schema;
const MAX_INT = 2_147_483_647;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The brand (and its workspace) a run was given. */
export interface Scope {
  brandId: string;
  workspaceId: string;
}

const validIds = (ids: Iterable<string>): string[] => [...new Set([...ids].filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))];

const assetCols = {
  id: assets.id, kind: assets.kind, archived: assets.archived, storageUrl: assets.storageUrl, sizeBytes: assets.sizeBytes, contentMd5: assets.contentMd5,
  durationSec: assets.durationSec, width: assets.width, height: assets.height, mimeType: assets.mimeType, mediaObjectId: assets.mediaObjectId,
};
const swapCols = {
  id: swaps.id, assetId: swaps.assetId, oldKey: swaps.oldKey, oldSizeBytes: swaps.oldSizeBytes, newKey: swaps.newKey, newMd5: swaps.newMd5, newSizeBytes: swaps.newSizeBytes,
  oldRemovedAt: swaps.oldRemovedAt, replacedAt: swaps.replacedAt, webCopyResetAt: swaps.webCopyResetAt, picturesStatus: swaps.picturesStatus,
};

/** The scope's assets among `ids`, each with its active swap. Ids of other brands or workspaces come back as not found. */
export async function loadFacts(scope: Scope, ids: Iterable<string>): Promise<Map<string, DbFacts>> {
  const valid = validIds(ids);
  const out = new Map<string, DbFacts>();
  for (const id of valid) out.set(id, { asset: null, active: null });
  if (valid.length === 0) return out;
  const rows = await db
    .select(assetCols)
    .from(assets)
    .innerJoin(brands, eq(brands.id, assets.brandId))
    .where(and(inArray(assets.id, valid), eq(assets.brandId, scope.brandId), eq(brands.workspaceId, scope.workspaceId)));
  for (const r of rows) out.get(r.id)!.asset = r as AssetFacts;
  const active = await db
    .select(swapCols)
    .from(swaps)
    .where(and(inArray(swaps.assetId, valid), eq(swaps.brandId, scope.brandId), eq(swaps.workspaceId, scope.workspaceId), isNull(swaps.undoneAt)));
  for (const s of active) {
    const f = out.get(s.assetId);
    if (f?.asset) f.active = s as ActiveSwap;
  }
  return out;
}

/** Old originals still in R2 (active swaps, old_removed_at null), and copies left behind by an undo. Not counted in the allowance. */
export async function storedLeftovers(workspaceId: string): Promise<{ originals: number; originalBytes: number; undoneCopies: number; undoneCopyBytes: number }> {
  const [o] = await db
    .select({ n: sql<string>`count(*)`, bytes: sql<string>`coalesce(sum(${swaps.oldSizeBytes}), 0)` })
    .from(swaps)
    .where(and(eq(swaps.workspaceId, workspaceId), isNull(swaps.undoneAt), isNull(swaps.oldRemovedAt)));
  const [u] = await db
    .select({ n: sql<string>`count(*)`, bytes: sql<string>`coalesce(sum(${swaps.newSizeBytes}), 0)` })
    .from(swaps)
    .where(and(eq(swaps.workspaceId, workspaceId), sql`${swaps.undoneAt} is not null`));
  return { originals: Number(o?.n ?? 0), originalBytes: Number(o?.bytes ?? 0), undoneCopies: Number(u?.n ?? 0), undoneCopyBytes: Number(u?.bytes ?? 0) };
}

/** MD5s of originals the brand replaced with a copy (any swap, undone or not): "already in the library" for the importer. */
export async function replacedOriginalHashes(brandId: string): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ h: swaps.oldMd5 })
    .from(swaps)
    .innerJoin(assets, eq(assets.id, swaps.assetId))
    .where(and(eq(swaps.brandId, brandId), eq(assets.archived, false), sql`${swaps.oldMd5} is not null`));
  return new Set(rows.flatMap((r) => (r.h ? [r.h] : [])));
}

export class ChangedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChangedError";
  }
}

export interface SwapInput {
  scope: Scope;
  /** The row as the checks saw it, right before the upload. */
  asset: AssetFacts;
  oldKey: string;
  /** The original's size: the row's, or R2's when the row has none (over 2 GB). */
  oldSizeBytes: number;
  newKey: string;
  newSizeBytes: number;
  newMd5: string;
  newWidth: number | null;
  newHeight: number | null;
  newDurationSec: number | null;
  replacedBy: string;
}

/**
 * In ONE transaction: the asset still is what the checks saw (same file, size and MD5; locked), a swap row is written and
 * the asset points at the copy. Only storage_url, size_bytes, width, height, mime_type, content_md5 and (when empty)
 * duration_sec change; everything else on the row stays. Throws ChangedError (nothing written) when the row moved.
 */
export async function recordSwap(input: SwapInput): Promise<ActiveSwap> {
  const { scope, asset } = input;
  const oldUrl = `r2://${input.oldKey}`;
  return db.transaction(async (tx) => {
    const [now] = await tx
      .select({ storageUrl: assets.storageUrl, sizeBytes: assets.sizeBytes, contentMd5: assets.contentMd5, durationSec: assets.durationSec })
      .from(assets)
      .where(and(eq(assets.id, asset.id), eq(assets.brandId, scope.brandId)))
      .for("update");
    if (!now || now.storageUrl !== oldUrl || now.sizeBytes !== asset.sizeBytes || now.contentMd5 !== asset.contentMd5) throw new ChangedError("the asset changed while the copy was uploaded");
    const fillDuration = now.durationSec === null && input.newDurationSec !== null;
    const [row] = await tx
      .insert(swaps)
      .values({
        assetId: asset.id, workspaceId: scope.workspaceId, brandId: scope.brandId,
        oldKey: input.oldKey, oldSizeBytes: input.oldSizeBytes, oldMd5: asset.contentMd5, oldWidth: asset.width, oldHeight: asset.height, oldMimeType: asset.mimeType,
        durationFilled: fillDuration,
        newKey: input.newKey, newSizeBytes: input.newSizeBytes, newMd5: input.newMd5, newWidth: input.newWidth, newHeight: input.newHeight, newMimeType: "video/mp4",
        replacedBy: input.replacedBy,
      })
      .returning(swapCols);
    const updated = await tx
      .update(assets)
      .set({
        storageUrl: `r2://${input.newKey}`,
        sizeBytes: input.newSizeBytes <= MAX_INT ? input.newSizeBytes : null,
        width: input.newWidth,
        height: input.newHeight,
        mimeType: "video/mp4",
        contentMd5: input.newMd5,
        ...(fillDuration ? { durationSec: Math.round(input.newDurationSec!) } : {}),
      })
      .where(and(eq(assets.id, asset.id), eq(assets.brandId, scope.brandId), eq(assets.storageUrl, oldUrl)))
      .returning({ id: assets.id });
    if (updated.length !== 1) throw new ChangedError("the asset changed while it was being swapped");
    return row as ActiveSwap;
  });
}

/** Follow-up: the asset's web copy is forgotten (only while it still points at `currentKey`), so the clip editor makes a new one. */
export async function resetWebCopy(scope: Scope, swapId: string, assetId: string, currentKey: string): Promise<boolean> {
  const done = await db
    .update(assets)
    .set({ webCopyStatus: "none", webCopyKey: null, webCopyJobId: null, webCopyRequestedAt: null, webCopyError: null, webCopySizeBytes: null, webCopyComputeSeconds: null })
    .where(and(eq(assets.id, assetId), eq(assets.brandId, scope.brandId), eq(assets.storageUrl, `r2://${currentKey}`)))
    .returning({ id: assets.id });
  if (done.length === 0) return false;
  await db.update(swaps).set({ webCopyResetAt: new Date() }).where(eq(swaps.id, swapId));
  return true;
}

/** Follow-up: how remaking the thumbnail and contact sheet went. */
export async function markPictures(swapId: string, ok: boolean, error: string | null): Promise<void> {
  await db
    .update(swaps)
    .set(ok ? { picturesStatus: "done", picturesError: null, picturesDoneAt: new Date() } : { picturesStatus: "failed", picturesError: (error ?? "failed").slice(0, 500) })
    .where(eq(swaps.id, swapId));
}

export interface UndoRow {
  id: string;
  assetId: string;
  oldKey: string;
  oldSizeBytes: number;
  oldMd5: string | null;
  oldWidth: number | null;
  oldHeight: number | null;
  oldMimeType: string | null;
  durationFilled: boolean;
  newKey: string;
  oldRemovedAt: Date | null;
}

/** The scope's active swaps for `ids`, with what undo needs. */
export async function loadUndoRows(scope: Scope, ids: Iterable<string>): Promise<Map<string, UndoRow>> {
  const valid = validIds(ids);
  if (valid.length === 0) return new Map();
  const rows = await db
    .select({
      id: swaps.id, assetId: swaps.assetId, oldKey: swaps.oldKey, oldSizeBytes: swaps.oldSizeBytes, oldMd5: swaps.oldMd5, oldWidth: swaps.oldWidth, oldHeight: swaps.oldHeight,
      oldMimeType: swaps.oldMimeType, durationFilled: swaps.durationFilled, newKey: swaps.newKey, oldRemovedAt: swaps.oldRemovedAt,
    })
    .from(swaps)
    .where(and(inArray(swaps.assetId, valid), eq(swaps.brandId, scope.brandId), eq(swaps.workspaceId, scope.workspaceId), isNull(swaps.undoneAt)));
  return new Map(rows.map((r) => [r.assetId, r]));
}

/** In one transaction: the asset points at its old file again (only while it points at the copy and the old file is kept), and the swap is marked undone. */
export async function recordUndo(scope: Scope, row: UndoRow, by: string): Promise<void> {
  await db.transaction(async (tx) => {
    const marked = await tx
      .update(swaps)
      .set({ undoneAt: new Date(), undoneBy: by })
      .where(and(eq(swaps.id, row.id), isNull(swaps.undoneAt), isNull(swaps.oldRemovedAt)))
      .returning({ id: swaps.id });
    if (marked.length !== 1) throw new ChangedError("the swap was undone or its original removed meanwhile");
    const updated = await tx
      .update(assets)
      .set({
        storageUrl: `r2://${row.oldKey}`,
        sizeBytes: row.oldSizeBytes <= MAX_INT ? row.oldSizeBytes : null,
        width: row.oldWidth,
        height: row.oldHeight,
        mimeType: row.oldMimeType,
        contentMd5: row.oldMd5,
        ...(row.durationFilled ? { durationSec: null } : {}),
      })
      .where(and(eq(assets.id, row.assetId), eq(assets.brandId, scope.brandId), eq(assets.storageUrl, `r2://${row.newKey}`)))
      .returning({ id: assets.id });
    if (updated.length !== 1) throw new ChangedError("the asset no longer points at its copy");
  });
}

/** Undo's own follow-up rows reuse the swap's columns: pictures are made again from the original. */
export async function markPicturesPending(swapId: string): Promise<void> {
  await db.update(swaps).set({ picturesStatus: "pending", picturesError: null }).where(eq(swaps.id, swapId));
}
