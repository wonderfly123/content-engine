/**
 * Storage the platform pays for, capped per workspace. Uploaded files land on the platform's
 * file store, so every workspace gets a fixed allowance until paid add-ons exist.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/** Included storage per workspace, unless the platform admin has set a different allowance. */
export const STORAGE_LIMIT_BYTES = 5 * 1024 * 1024 * 1024;

/** The workspace's allowance: its own if one is set, else the default. */
export async function workspaceStorageLimit(workspaceId: string): Promise<number> {
  const [row] = await db
    .select({ limit: schema.workspaces.storageLimitBytes })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, workspaceId))
    .limit(1);
  return row?.limit && row.limit > 0 ? row.limit : STORAGE_LIMIT_BYTES;
}

/**
 * Bytes of uploaded files across the workspace: its brands' assets plus its media objects on R2
 * (clips still uploading count, so a batch cannot overshoot; deleted ones do not).
 *
 * A library video's web copy (assets.web_copy_size_bytes, lib/assets/web-copy.ts) is NOT counted: it is derived from
 * the original, small, and made again on demand, so it is the platform's cost, not the workspace's upload. A cut
 * rendered in the cloud from its clips (lib/reels/cloud-render.ts) IS counted, through its media_objects row.
 *
 * A library original replaced by a smaller copy (asset_replaced_files, scripts/replace-asset-files.ts) counts at the
 * copy's size (assets.size_bytes is the copy's). The old original, while it is still kept in R2 for undo
 * (old_removed_at null), is NOT counted: it is the owner's safety net, removed only by scripts/remove-replaced-originals.ts.
 * The replace script's dry run and report show how many GB of such originals are still stored.
 */
export async function workspaceStorageBytes(workspaceId: string): Promise<number> {
  const [assets] = await db
    .select({ bytes: sql<string>`coalesce(sum(${schema.assets.sizeBytes}), 0)` })
    .from(schema.assets)
    .innerJoin(schema.brands, eq(schema.brands.id, schema.assets.brandId))
    // A library entry for an uploaded clip is the clip itself, already counted below.
    .where(and(eq(schema.brands.workspaceId, workspaceId), isNull(schema.assets.mediaObjectId)));
  const [media] = await db
    .select({ bytes: sql<string>`coalesce(sum(${schema.mediaObjects.sizeBytes}), 0)` })
    .from(schema.mediaObjects)
    .where(and(eq(schema.mediaObjects.workspaceId, workspaceId), isNull(schema.mediaObjects.deletedAt)));
  return Number(assets?.bytes ?? 0) + Number(media?.bytes ?? 0);
}

/**
 * `workspaceStorageBytes` for every workspace at once (Nekter Support > Organizations and Spend). A workspace with no
 * uploads is absent from the map. Same rule: library entries for uploaded clips are not counted twice, uploading clips
 * count, deleted ones do not.
 */
export async function storageBytesByWorkspace(): Promise<Map<string, number>> {
  const assets = await db
    .select({ workspaceId: schema.brands.workspaceId, bytes: sql<string>`coalesce(sum(${schema.assets.sizeBytes}), 0)` })
    .from(schema.assets)
    .innerJoin(schema.brands, eq(schema.brands.id, schema.assets.brandId))
    .where(isNull(schema.assets.mediaObjectId))
    .groupBy(schema.brands.workspaceId);
  const media = await db
    .select({ workspaceId: schema.mediaObjects.workspaceId, bytes: sql<string>`coalesce(sum(${schema.mediaObjects.sizeBytes}), 0)` })
    .from(schema.mediaObjects)
    .where(isNull(schema.mediaObjects.deletedAt))
    .groupBy(schema.mediaObjects.workspaceId);
  const out = new Map<string, number>();
  for (const r of [...assets, ...media]) out.set(r.workspaceId, (out.get(r.workspaceId) ?? 0) + Number(r.bytes ?? 0));
  return out;
}

export interface StorageRoom {
  usedBytes: number;
  limitBytes: number;
  /** True when the workspace has used up its allowance. */
  full: boolean;
}

export async function storageRoom(workspaceId: string, limitOverride?: number): Promise<StorageRoom> {
  const [usedBytes, limitBytes] = await Promise.all([
    workspaceStorageBytes(workspaceId),
    limitOverride ?? workspaceStorageLimit(workspaceId),
  ]);
  return { usedBytes, limitBytes, full: usedBytes >= limitBytes };
}

/** The body of a 413 answer when a workspace is out of storage. */
export function storageFullBody(room: StorageRoom) {
  const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
  return { error: "storage_limit", message: `This organization has used ${gb(room.usedBytes)} GB of its ${gb(room.limitBytes)} GB of storage. Archive or delete files to upload more.`, ...room };
}
