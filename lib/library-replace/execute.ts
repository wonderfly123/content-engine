/**
 * --execute: for each planned asset, in this order, each step checked before the next, safe to re-run:
 *
 *   1. checks again on the row as it is now (./plan.ts), the copy's MD5; an original over 2 GB (no size on the row) is
 *      compared with R2's size of it
 *   2. upload the copy to its own derived key (lib/storage/keys.ts buildLibraryCopyKey; never the original's), then HEAD
 *      it: size, and MD5 when R2's ETag is one (single-part uploads). A copy already there and whole is not uploaded again
 *   3. ONE transaction (./db.ts recordSwap): the swap row and the asset pointing at the copy
 *   4. follow-ups, each recorded on the swap row and retried by the next run: the web copy reset, then the thumbnail and
 *      contact sheet made again from the copy (no AI tagging, no people matching)
 *
 * The original object is never deleted here (scripts/remove-replaced-originals.ts does that, from an approved list).
 * Storage and pictures are injected (Deps) so tests fake them; the database is the app's.
 */
import { buildLibraryCopyKey } from "@/lib/storage/keys";
import { ChangedError, loadFacts, loadUndoRows, markPictures, markPicturesPending, recordSwap, recordUndo, resetWebCopy, type Scope, type UndoRow } from "./db";
import { planItem, SKIP_TEXT, workspaceKeyOf, type ActiveSwap, type CopyEntry, type SkipReason } from "./plan";

export interface Head {
  size: number;
  etag: string | null;
}

export interface Deps {
  head(key: string): Promise<Head | null>;
  upload(key: string, file: string, size: number, contentType: string): Promise<void>;
  md5(file: string): Promise<string>;
  /** Thumbnail and contact sheet from `source` (a local file), or from the asset's stored file when null. No AI. */
  remakePictures(assetId: string, source: string | null): Promise<{ ok: boolean; error?: string }>;
}

export type Outcome =
  | { id: string; result: "replaced"; oldBytes: number; newBytes: number; uploaded: boolean; etagChecked: boolean; followUps: FollowUps }
  | { id: string; result: "already_replaced"; oldBytes: number; newBytes: number; followUps: FollowUps }
  | { id: string; result: "skipped"; reasons: string[] }
  | { id: string; result: "failed"; step: string; error: string };

export interface FollowUps {
  webCopy: "done" | "failed" | "skipped";
  pictures: "done" | "failed" | "skipped";
  error?: string;
}

const short = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/https?:\/\/\S+/g, "[url]").slice(0, 300);

/** An R2 ETag that is a plain MD5 (single-part upload) must equal the copy's; a multipart one ("...-N") cannot be compared. */
export function etagMatches(etag: string | null, md5: string): { ok: boolean; checked: boolean } {
  const t = (etag ?? "").replace(/"/g, "").toLowerCase();
  if (/^[0-9a-f]{32}$/.test(t)) return { ok: t === md5, checked: true };
  return { ok: true, checked: false };
}

/** Step 4, for a swap whose asset points at its copy. Only what is not done yet; failures are recorded, never thrown. */
export async function followUps(scope: Scope, assetId: string, swap: Pick<ActiveSwap, "id" | "webCopyResetAt" | "picturesStatus">, currentKey: string, source: string | null, deps: Deps): Promise<FollowUps> {
  const out: FollowUps = { webCopy: "skipped", pictures: "skipped" };
  if (!swap.webCopyResetAt) {
    try {
      out.webCopy = (await resetWebCopy(scope, swap.id, assetId, currentKey)) ? "done" : "failed";
    } catch (err) {
      out.webCopy = "failed";
      out.error = `web copy: ${short(err)}`;
    }
  }
  if (swap.picturesStatus !== "done") {
    try {
      const made = await deps.remakePictures(assetId, source);
      await markPictures(swap.id, made.ok, made.error ?? null);
      out.pictures = made.ok ? "done" : "failed";
      if (!made.ok) out.error = `pictures: ${made.error ?? "failed"}`;
    } catch (err) {
      out.pictures = "failed";
      out.error = `pictures: ${short(err)}`;
      await markPictures(swap.id, false, short(err)).catch(() => undefined);
    }
  }
  return out;
}

/** One asset, steps 1 to 4. */
export async function replaceOne(scope: Scope, entry: CopyEntry, by: string, deps: Deps): Promise<Outcome> {
  const id = entry.id;
  let step = "check";
  try {
    const facts = (await loadFacts(scope, [id])).get(id) ?? { asset: null, active: null };
    const item = planItem(entry, scope.workspaceId, facts);
    if (item.status === "already_replaced" && facts.active) {
      return { id, result: "already_replaced", oldBytes: facts.active.oldSizeBytes, newBytes: facts.active.newSizeBytes, followUps: await followUps(scope, id, facts.active, facts.active.newKey, entry.copyPath, deps) };
    }
    if (item.status === "skip") return { id, result: "skipped", reasons: item.reasons.map((r) => `${r}: ${SKIP_TEXT[r as SkipReason]}`) };
    const asset = facts.asset!;
    const oldKey = workspaceKeyOf(asset.storageUrl, scope.workspaceId)!;
    const copyPath = entry.copyPath!;
    const newBytes = entry.copyBytes!;
    let oldBytes = asset.sizeBytes;
    if (oldBytes === null) {
      // Over 2 GB: the row keeps no size, so R2's size of the original is compared with the sidecar's.
      const head = await deps.head(oldKey);
      if (!head || head.size !== entry.sidecar!.source.sizeBytes) return { id, result: "skipped", reasons: [`changed_since_copy: ${SKIP_TEXT.changed_since_copy} (R2 size)`] };
      oldBytes = head.size;
      if (newBytes >= oldBytes) return { id, result: "skipped", reasons: [`not_smaller: ${SKIP_TEXT.not_smaller}`] };
    }
    const md5 = await deps.md5(copyPath);
    if (asset.contentMd5 === md5) return { id, result: "skipped", reasons: ["same_file: the copy is byte for byte the original"] };

    step = "upload";
    const newKey = buildLibraryCopyKey({ workspaceId: scope.workspaceId, assetId: id, md5 });
    if (newKey === oldKey) return { id, result: "skipped", reasons: ["same_key: the copy's key is the original's"] };
    const before = await deps.head(newKey);
    const whole = (h: Head | null) => !!h && h.size === newBytes && etagMatches(h.etag, md5).ok;
    let uploaded = false;
    if (!whole(before)) {
      await deps.upload(newKey, copyPath, newBytes, "video/mp4");
      uploaded = true;
    }
    step = "verify upload";
    const after = await deps.head(newKey);
    if (!after) throw new Error("the copy is not in R2 after the upload");
    if (after.size !== newBytes) throw new Error(`R2 holds ${after.size} bytes, the copy has ${newBytes}`);
    const tag = etagMatches(after.etag, md5);
    if (!tag.ok) throw new Error("R2's MD5 (ETag) of the copy differs from the copy's");

    step = "swap";
    const swap = await recordSwap({
      scope, asset, oldKey, oldSizeBytes: oldBytes, newKey, newSizeBytes: newBytes, newMd5: md5,
      newWidth: entry.probe?.width ?? null, newHeight: entry.probe?.height ?? null, newDurationSec: entry.probe?.durationSec ?? null, replacedBy: by,
    });

    step = "follow-ups";
    return { id, result: "replaced", oldBytes, newBytes, uploaded, etagChecked: tag.checked, followUps: await followUps(scope, id, swap, newKey, copyPath, deps) };
  } catch (err) {
    if (err instanceof ChangedError) return { id, result: "skipped", reasons: [`changed_since_copy: ${err.message}`] };
    return { id, result: "failed", step, error: short(err) };
  }
}

export async function runReplace(scope: Scope, entries: readonly CopyEntry[], by: string, deps: Deps, log: (line: string) => void = () => undefined): Promise<Outcome[]> {
  const out: Outcome[] = [];
  let n = 0;
  for (const e of entries) {
    const o = await replaceOne(scope, e, by, deps);
    out.push(o);
    n++;
    const detail = o.result === "failed" ? ` at ${o.step}: ${o.error}` : o.result === "skipped" ? `: ${o.reasons.join("; ")}` : o.followUps.error ? ` (follow-up: ${o.followUps.error})` : "";
    log(`[${n}/${entries.length}] ${o.result.toUpperCase()} ${e.id}${detail}`);
  }
  return out;
}

// ---- undo ----------------------------------------------------------------------------------------------------------

export type UndoOutcome = { id: string; result: "undone" | "would_undo"; followUps?: FollowUps } | { id: string; result: "refused"; reason: string } | { id: string; result: "failed"; error: string };

/** Why an asset cannot be undone, from the database alone (null when it can). */
export function undoRefusal(row: UndoRow | undefined, storageUrl: string | null): string | null {
  if (!row) return "no active replacement for this asset in this brand";
  if (row.oldRemovedAt) return "its original was already removed from R2";
  if (storageUrl !== `r2://${row.newKey}`) return "the asset no longer points at its copy";
  return null;
}

/** --undo: points each asset back at its kept original. Without `execute` only reports what it would do (database reads only). */
export async function runUndo(scope: Scope, ids: readonly string[], by: string, execute: boolean, deps: Deps): Promise<UndoOutcome[]> {
  const rows = await loadUndoRows(scope, ids);
  const facts = await loadFacts(scope, ids);
  const out: UndoOutcome[] = [];
  for (const raw of ids) {
    const id = raw.toLowerCase();
    const row = rows.get(id);
    const refusal = undoRefusal(row, facts.get(id)?.asset?.storageUrl ?? null);
    if (refusal || !row) {
      out.push({ id, result: "refused", reason: refusal ?? "not found" });
      continue;
    }
    if (!execute) {
      out.push({ id, result: "would_undo" });
      continue;
    }
    try {
      const head = await deps.head(row.oldKey);
      if (!head) {
        out.push({ id, result: "refused", reason: "the original is not in R2" });
        continue;
      }
      if (head.size !== row.oldSizeBytes) {
        out.push({ id, result: "refused", reason: `the original in R2 has ${head.size} bytes, the record says ${row.oldSizeBytes}` });
        continue;
      }
      await recordUndo(scope, row, by);
    } catch (err) {
      out.push(err instanceof ChangedError ? { id, result: "refused", reason: err.message } : { id, result: "failed", error: short(err) });
      continue;
    }
    // The web copy and pictures were made from the copy: made again from the original. Recorded on the (undone) swap row.
    await markPicturesPending(row.id).catch(() => undefined);
    out.push({ id, result: "undone", followUps: await followUps(scope, id, { id: row.id, webCopyResetAt: null, picturesStatus: "pending" }, row.oldKey, null, deps) });
  }
  return out;
}
