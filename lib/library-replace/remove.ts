/**
 * Removing replaced originals from R2, deliberately awkward (scripts/remove-replaced-originals.ts): only the asset ids
 * named one per line in a list file the owner approved; no wildcard, no "all". For each listed asset of the brand, its
 * active swap's old object is deleted only when the asset still points at the swap's new key, the new object is in R2
 * at the recorded size, and no asset points at the old key. Then old_removed_at is set. Anything else is refused.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Scope } from "./db";
import type { Head } from "./execute";
import { workspaceKeyOf } from "./plan";

const { assets, assetReplacedFiles: swaps } = schema;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The list file: one asset id per line; blank lines and `#` comments allowed. Any other line refuses the whole file. */
export function parseRemovalList(text: string): { ok: true; ids: string[] } | { ok: false; error: string } {
  const ids: string[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/#.*$/, "").trim();
    if (!line) continue;
    if (!UUID.test(line)) return { ok: false, error: `Line ${i + 1} is not one asset id (no wildcards, no "all"): ${JSON.stringify(line.slice(0, 60))}` };
    ids.push(line.toLowerCase());
  }
  if (ids.length === 0) return { ok: false, error: "The list names no asset." };
  return { ok: true, ids: [...new Set(ids)] };
}

export interface RemovalItem {
  assetId: string;
  swapId: string | null;
  oldKey: string | null;
  oldSizeBytes: number | null;
  replacedAt: Date | null;
  newKey: string | null;
  newPresent: boolean | null;
  pointsAtNew: boolean | null;
  /** null when it may be removed. */
  refusal: string | null;
}

export interface StorageOps {
  head(key: string): Promise<Head | null>;
  /** Deletes one object; an object already gone is not an error. */
  remove(key: string): Promise<void>;
}

/** What would be removed for each listed id, and why not. Reads the database and HEADs the new objects; changes nothing. */
export async function planRemoval(scope: Scope, ids: readonly string[], storage: Pick<StorageOps, "head">): Promise<RemovalItem[]> {
  const wanted = [...new Set(ids.map((i) => i.toLowerCase()).filter((i) => UUID.test(i)))];
  if (wanted.length === 0) return [];
  // Only rows of this brand and workspace, only the listed assets: nothing else is ever looked at.
  const rows = await db
    .select({ id: swaps.id, assetId: swaps.assetId, oldKey: swaps.oldKey, oldSizeBytes: swaps.oldSizeBytes, newKey: swaps.newKey, newSizeBytes: swaps.newSizeBytes, replacedAt: swaps.replacedAt, oldRemovedAt: swaps.oldRemovedAt })
    .from(swaps)
    .where(and(inArray(swaps.assetId, wanted), eq(swaps.brandId, scope.brandId), eq(swaps.workspaceId, scope.workspaceId), isNull(swaps.undoneAt)));
  const byAsset = new Map(rows.map((r) => [r.assetId, r]));
  const current = await db.select({ id: assets.id, storageUrl: assets.storageUrl }).from(assets).where(and(inArray(assets.id, wanted), eq(assets.brandId, scope.brandId)));
  const urlOf = new Map(current.map((r) => [r.id, r.storageUrl]));
  const out: RemovalItem[] = [];
  for (const assetId of wanted) {
    const r = byAsset.get(assetId);
    if (!r) {
      out.push({ assetId, swapId: null, oldKey: null, oldSizeBytes: null, replacedAt: null, newKey: null, newPresent: null, pointsAtNew: null, refusal: "no active replacement for this asset in this brand" });
      continue;
    }
    const item: RemovalItem = { assetId, swapId: r.id, oldKey: r.oldKey, oldSizeBytes: r.oldSizeBytes, replacedAt: r.replacedAt, newKey: r.newKey, newPresent: null, pointsAtNew: urlOf.get(assetId) === `r2://${r.newKey}`, refusal: null };
    const head = await storage.head(r.newKey);
    item.newPresent = !!head && head.size === r.newSizeBytes;
    const sharing = await db.select({ id: assets.id }).from(assets).where(eq(assets.storageUrl, `r2://${r.oldKey}`)).limit(1);
    if (r.oldRemovedAt) item.refusal = "already removed";
    else if (r.oldKey === r.newKey) item.refusal = "the old and new keys are the same";
    else if (!workspaceKeyOf(`r2://${r.oldKey}`, scope.workspaceId)) item.refusal = "the old key is not under this workspace";
    else if (!item.pointsAtNew) item.refusal = "the asset no longer points at its copy";
    else if (!head) item.refusal = "the new file is missing from R2";
    else if (!item.newPresent) item.refusal = `the new file in R2 has ${head.size} bytes, the record says ${r.newSizeBytes}`;
    else if (sharing.length > 0) item.refusal = "an asset still points at the old file";
    out.push(item);
  }
  return out;
}

export type RemovalOutcome = { assetId: string; result: "removed"; bytes: number } | { assetId: string; result: "refused"; reason: string } | { assetId: string; result: "failed"; error: string };

/** --execute: plans again right before each deletion (the same checks), deletes the old object, records old_removed_at. */
export async function removeOriginals(scope: Scope, ids: readonly string[], storage: StorageOps): Promise<RemovalOutcome[]> {
  const out: RemovalOutcome[] = [];
  for (const id of ids) {
    const [item] = await planRemoval(scope, [id], storage);
    if (!item) {
      out.push({ assetId: id, result: "refused", reason: "not an asset id" });
      continue;
    }
    if (item.refusal || !item.oldKey || !item.swapId) {
      out.push({ assetId: item.assetId, result: "refused", reason: item.refusal ?? "not found" });
      continue;
    }
    try {
      await storage.remove(item.oldKey);
      await db.update(swaps).set({ oldRemovedAt: new Date() }).where(and(eq(swaps.id, item.swapId), isNull(swaps.oldRemovedAt)));
      out.push({ assetId: item.assetId, result: "removed", bytes: item.oldSizeBytes ?? 0 });
    } catch (err) {
      out.push({ assetId: item.assetId, result: "failed", error: (err as Error).message.slice(0, 300) });
    }
  }
  return out;
}
