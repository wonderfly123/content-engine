import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { AssetRow } from "./asset-card";
import type { AssetPage } from "./use-asset-library";

/** Changes loaded rows in every cached library listing at once, so a bulk action shows before the server answers. */
export function patchCachedAssets(queryClient: QueryClient, ids: ReadonlySet<string>, patch: Partial<AssetRow> | ((a: AssetRow) => Partial<AssetRow>)): void {
  queryClient.setQueriesData<InfiniteData<AssetPage>>({ queryKey: ["assets", "list"] }, (old) => {
    if (!old) return old;
    return {
      ...old,
      pages: old.pages.map((p) => ({ ...p, assets: p.assets.map((a) => (ids.has(a.id) ? { ...a, ...(typeof patch === "function" ? patch(a) : patch) } : a)) })),
    };
  });
}

export async function patchAsset(id: string, body: Record<string, unknown>): Promise<boolean> {
  const res = await fetch(`/api/assets/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return res.ok;
}

/** Like patchAsset, and says whether the server skipped the section change (a Posted asset, a logo or a graphic). */
export async function patchAssetSection(id: string, body: Record<string, unknown>): Promise<{ ok: boolean; skipped: boolean }> {
  const res = await fetch(`/api/assets/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) return { ok: false, skipped: false };
  const json = (await res.json().catch(() => null)) as { skipped?: string[] } | null;
  return { ok: true, skipped: Boolean(json?.skipped?.includes("section")) };
}
