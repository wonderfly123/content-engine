import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { AssetPage } from "./use-asset-library";

export interface PurgeResult {
  deleted: string[];
  skipped: { id: string; reason: "in_use" | "not_found" }[];
  failed: { id: string; reason: string }[];
}

/** "Deleted 8. Kept 2 that are used in posts." Only says what happened. */
export function purgeSummary(r: PurgeResult): string {
  const kept = r.skipped.filter((s) => s.reason === "in_use").length;
  const gone = r.skipped.length - kept;
  const parts = [r.deleted.length > 0 ? `Deleted ${r.deleted.length}.` : "Nothing was deleted."];
  if (kept > 0) parts.push(`Kept ${kept} that ${kept === 1 ? "is" : "are"} used in posts.`);
  if (gone > 0) parts.push(`${gone} ${gone === 1 ? "was" : "were"} already gone.`);
  if (r.failed.length > 0) parts.push(`${r.failed.length} could not be deleted; try again.`);
  return parts.join(" ");
}

export async function purgeAssetsRequest(brandId: string, assetIds: string[]): Promise<PurgeResult> {
  const res = await fetch("/api/assets/purge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ brandId, assetIds, confirm: true }) });
  if (!res.ok) throw new Error("The delete did not go through.");
  return (await res.json()) as PurgeResult;
}

/** Takes the assets out of every loaded library listing at once (and lowers the totals), so a delete shows before the server answers. */
export function removeCachedAssets(queryClient: QueryClient, ids: ReadonlySet<string>): void {
  queryClient.setQueriesData<InfiniteData<AssetPage>>({ queryKey: ["assets", "list"] }, (old) => {
    if (!old) return old;
    const removed = old.pages.reduce((n, p) => n + p.assets.filter((a) => ids.has(a.id)).length, 0);
    if (removed === 0) return old;
    return { ...old, pages: old.pages.map((p) => ({ ...p, total: Math.max(0, p.total - removed), assets: p.assets.filter((a) => !ids.has(a.id)) })) };
  });
}

/** Assets being deleted right now, so the same ones are never sent twice (a double click, a second dialog). */
const inFlight = new Set<string>();

/**
 * Deletes at once on screen and in the background on the server: the cards leave the grid immediately, a persistent toast
 * says "Deleting N…" and then what happened, and the library is refreshed afterwards (which brings back any card the server
 * kept or could not delete). Not tied to a component, so it carries on after the dialog closes or the page is left.
 * Returns false when every id was already being deleted.
 */
export function startPurge(queryClient: QueryClient, brandId: string, assetIds: readonly string[]): boolean {
  const ids = [...new Set(assetIds)].filter((id) => !inFlight.has(id));
  if (ids.length === 0) return false;
  for (const id of ids) inFlight.add(id);
  const toastId = toast.loading(`Deleting ${ids.length}…`, { duration: Infinity });
  void (async () => {
    // A listing that is loading right now must not bring the cards back before the answer.
    await queryClient.cancelQueries({ queryKey: ["assets"] });
    removeCachedAssets(queryClient, new Set(ids));
    try {
      const result = await purgeAssetsRequest(brandId, ids);
      const text = purgeSummary(result);
      if (result.failed.length > 0) toast.error(text, { id: toastId, duration: 10_000 });
      else toast.success(text, { id: toastId, duration: 6_000 });
    } catch {
      toast.error("The delete did not go through. Your files are still there.", { id: toastId, duration: 10_000 });
    } finally {
      for (const id of ids) inFlight.delete(id);
      // Always refresh: it shows the true library, and puts back whatever was kept or failed.
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
    }
  })();
  return true;
}
