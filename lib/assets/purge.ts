/**
 * Permanent deletion of library assets: every R2 object an asset owns, then its database row.
 *
 * An asset that anything still uses is skipped, never deleted:
 *   - draft_assets.asset_id (the posts' and drafts' media; the same rows that make the "used N×" count), and
 *   - campaign_items.asset_ids (clips a campaign plan would use; a JSON list with no foreign key).
 *
 * Objects go first. Only keys under this workspace's `ws/<workspaceId>/` prefix are ever deleted; an `r2://` url that
 * points elsewhere (or tries path tricks) makes the asset fail and keeps its row; urls that are not R2 (Vercel Blob,
 * https links) are not ours to delete and are left alone. An object that is already gone counts as deleted. If R2
 * really errors, the row stays and the asset is reported in `failed`.
 *
 * A deleted asset that came from the folder importer has its source_path added to the brand's `importSkipPaths`
 * (lib/assets/import-skip.ts) so the next import does not upload it again; any deleted asset that has a content
 * fingerprint (lib/assets/md5.ts) has it added to `importSkipHashes`, so the same file is recognised under another path
 * or in a later upload.
 *
 * Speed: objects of one asset are removed at the same time, and PURGE_CONCURRENCY assets at once (see purgeAssets).
 *
 * A library original replaced by a smaller copy (asset_replaced_files) that is still kept in R2 for undo goes with its
 * asset, and so does a copy an undo left behind; the original's fingerprint is remembered too, so it is not imported again.
 *
 * Storage accounting needs nothing more (lib/limits/storage.ts sums rows): deleting an asset row stops its sizeBytes
 * counting, and an asset that is a chat clip (media_object_id) is counted through its media object, which is marked
 * deleted here (deleted_at, as lib/media/retention.ts does) so it stops counting too.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { rememberDeletedImportHashes, rememberDeletedImportPaths } from "@/lib/assets/import-skip";
import { frameKey } from "@/lib/media/describe";
import { deleteObject, R2_URI_PREFIX, StorageRequestError } from "@/lib/storage/r2";

const { assets, draftAssets, campaignItems, mediaObjects, assetReplacedFiles } = schema;

export interface PurgeInput {
  brandId: string;
  workspaceId: string;
  assetIds: readonly string[];
}

export interface PurgeResult {
  deleted: string[];
  skipped: { id: string; reason: "in_use" | "not_found" }[];
  failed: { id: string; reason: string }[];
}

type KeyPlan = { ok: true; key: string | null } | { ok: false; reason: string };

/** The R2 key inside a stored url: null for urls that are not R2 (nothing of ours to delete), a refusal for keys outside the workspace. */
export function keyFromUrl(url: string | null | undefined, workspaceId: string): KeyPlan {
  if (!url || !url.startsWith(R2_URI_PREFIX)) return { ok: true, key: null };
  const key = url.slice(R2_URI_PREFIX.length);
  const prefix = `ws/${workspaceId.toLowerCase()}/`;
  const rest = key.slice(prefix.length);
  // eslint-disable-next-line no-control-regex
  const tricks = /[\\\u0000-\u001f\u007f]/.test(key) || rest.split("/").some((s) => s === "" || s === "." || s === "..");
  if (!/^[0-9a-f-]{36}$/i.test(workspaceId) || !key.startsWith(prefix) || !rest || tricks) {
    return { ok: false, reason: "storage_key_outside_workspace" };
  }
  return { ok: true, key };
}

/** Which of `ids` something still uses. */
async function idsInUse(brandId: string, ids: readonly string[]): Promise<Set<string>> {
  const inDrafts = await db.selectDistinct({ id: draftAssets.assetId }).from(draftAssets).where(inArray(draftAssets.assetId, [...ids]));
  const plans = await db.select({ assetIds: campaignItems.assetIds }).from(campaignItems).where(eq(campaignItems.brandId, brandId));
  const wanted = new Set(ids);
  const used = new Set(inDrafts.map((r) => r.id));
  for (const p of plans) for (const id of p.assetIds ?? []) if (wanted.has(id)) used.add(id);
  return used;
}

async function removeObject(key: string): Promise<void> {
  try {
    await deleteObject(key);
  } catch (err) {
    if (err instanceof StorageRequestError && err.status === 404) return; // already gone
    throw err;
  }
}

const describeError = (err: unknown): string => (err instanceof StorageRequestError ? err.message : `storage_error: ${(err as Error)?.name ?? "unknown"}`);

/** Assets handled at once. Each one's objects go in parallel too, so a call is limited by the slowest asset of a group, not by the sum. */
export const PURGE_CONCURRENCY = 6;

type Row = { id: string; storageUrl: string; thumbnailUrl: string | null; mediaObjectId: string | null; sourcePath: string | null; contentMd5: string | null; replaced?: Replaced };
/** What a replaced asset (asset_replaced_files) still keeps in R2: the original (kept for undo) or a copy left by an undo, and the originals' fingerprints. */
type Replaced = { keys: string[]; md5s: string[] };
type Outcome = { kind: "deleted"; row: Row } | { kind: "skipped"; reason: "in_use" | "not_found" } | { kind: "failed"; reason: string };

/** The keys an asset owns, or the reason to refuse (a key outside this workspace). */
function keysOf(row: Row, workspaceId: string): { keys: Set<string> } | { refused: string } {
  const keys = new Set<string>();
  for (const url of [row.storageUrl, row.thumbnailUrl, ...(row.replaced?.keys ?? []).map((k) => `${R2_URI_PREFIX}${k}`)]) {
    const plan = keyFromUrl(url, workspaceId);
    if (!plan.ok) return { refused: plan.reason };
    if (plan.key) keys.add(plan.key);
  }
  // The tagging picture and the thumbnail the upload flow writes next to every asset.
  keys.add(frameKey(workspaceId, row.id, "sheet"));
  keys.add(frameKey(workspaceId, row.id, "thumb"));
  return { keys };
}

/** Removes every object of one asset at the same time; the row is deleted only when all of them are gone. */
async function removeAsset(brandId: string, workspaceId: string, row: Row, keys: ReadonlySet<string>): Promise<Outcome> {
  const settled = await Promise.allSettled([...keys].map((key) => removeObject(key)));
  const rejected = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
  if (rejected) return { kind: "failed", reason: describeError(rejected.reason) };
  try {
    await db.delete(assets).where(and(eq(assets.id, row.id), eq(assets.brandId, brandId)));
  } catch (err) {
    return { kind: "failed", reason: `database_error: ${(err as Error)?.name ?? "unknown"}` };
  }
  if (row.mediaObjectId) {
    const now = new Date();
    await db
      .update(mediaObjects)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(mediaObjects.id, row.mediaObjectId), eq(mediaObjects.workspaceId, workspaceId), isNull(mediaObjects.deletedAt)))
      .catch((err) => console.warn(`[purge] could not mark media ${row.mediaObjectId} deleted: ${(err as Error).name}`));
  }
  return { kind: "deleted", row };
}

/**
 * Permanently deletes the brand's assets among `assetIds`; see the file comment for what is kept and what happens on errors.
 *
 * Speed without losing a safety rule: one "in use" lookup covers every asset up front. The assets are then handled in
 * groups of PURGE_CONCURRENCY; for each group the keys are checked against the workspace, then ONE more "in use" lookup
 * covers the whole group, and only after it answers do that group's assets start removing objects (all at the same
 * moment). So the second check still comes after the first and immediately before each asset's objects are removed.
 * Results are reported in the order the ids were given.
 */
export async function purgeAssets({ brandId, workspaceId, assetIds }: PurgeInput): Promise<PurgeResult> {
  const result: PurgeResult = { deleted: [], skipped: [], failed: [] };
  const ids = [...new Set(assetIds)];
  if (ids.length === 0) return result;

  const rows = await db
    .select({ id: assets.id, storageUrl: assets.storageUrl, thumbnailUrl: assets.thumbnailUrl, mediaObjectId: assets.mediaObjectId, sourcePath: assets.sourcePath, contentMd5: assets.contentMd5 })
    .from(assets)
    .where(and(eq(assets.brandId, brandId), inArray(assets.id, ids)));
  const byId = new Map<string, Row>(rows.map((r) => [r.id, r]));
  // A replaced asset's kept original, or a copy an undo left behind, goes with it; so does the original's fingerprint.
  if (rows.length) {
    const swaps = await db
      .select({ assetId: assetReplacedFiles.assetId, oldKey: assetReplacedFiles.oldKey, newKey: assetReplacedFiles.newKey, oldMd5: assetReplacedFiles.oldMd5, oldRemovedAt: assetReplacedFiles.oldRemovedAt, undoneAt: assetReplacedFiles.undoneAt })
      .from(assetReplacedFiles)
      .where(and(eq(assetReplacedFiles.brandId, brandId), inArray(assetReplacedFiles.assetId, rows.map((r) => r.id))));
    for (const s of swaps) {
      const row = byId.get(s.assetId);
      if (!row) continue;
      row.replaced ??= { keys: [], md5s: [] };
      const kept = s.undoneAt ? s.newKey : s.oldRemovedAt ? null : s.oldKey;
      if (kept) row.replaced.keys.push(kept);
      if (s.oldMd5) row.replaced.md5s.push(s.oldMd5);
    }
  }
  const used = await idsInUse(brandId, rows.map((r) => r.id));

  const outcomes = new Map<string, Outcome>();
  const todo: Row[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) outcomes.set(id, { kind: "skipped", reason: "not_found" });
    else if (used.has(id)) outcomes.set(id, { kind: "skipped", reason: "in_use" });
    else todo.push(row);
  }

  for (let i = 0; i < todo.length; i += PURGE_CONCURRENCY) {
    const group: Array<{ row: Row; keys: ReadonlySet<string> }> = [];
    for (const row of todo.slice(i, i + PURGE_CONCURRENCY)) {
      const plan = keysOf(row, workspaceId);
      if ("refused" in plan) outcomes.set(row.id, { kind: "failed", reason: plan.refused });
      else group.push({ row, keys: plan.keys });
    }
    if (group.length === 0) continue;
    // Something may have picked them since the first look: check again, once for the group, right before anything is removed.
    const usedNow = await idsInUse(brandId, group.map((g) => g.row.id));
    await Promise.all(
      group.map(async ({ row, keys }) => {
        outcomes.set(row.id, usedNow.has(row.id) ? { kind: "skipped", reason: "in_use" } : await removeAsset(brandId, workspaceId, row, keys));
      }),
    );
  }

  const deletedRows: Row[] = [];
  for (const id of ids) {
    const o = outcomes.get(id)!;
    if (o.kind === "deleted") {
      result.deleted.push(id);
      deletedRows.push(o.row);
    } else if (o.kind === "skipped") result.skipped.push({ id, reason: o.reason });
    else result.failed.push({ id, reason: o.reason });
  }
  // So neither the folder importer nor an upload brings them back unasked: one update for the paths (folder imports only)
  // and one for the content fingerprints (any stored file); a failure is logged and never fails the purge.
  await rememberDeletedImportPaths(brandId, deletedRows.flatMap((r) => (r.sourcePath ? [r.sourcePath] : [])));
  await rememberDeletedImportHashes(brandId, deletedRows.flatMap((r) => [...(r.contentMd5 ? [r.contentMd5] : []), ...(r.replaced?.md5s ?? [])]));
  return result;
}
