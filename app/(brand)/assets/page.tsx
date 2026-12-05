"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { CalendarDays, Loader2, Upload, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { UploadZone } from "@/components/assets/upload-zone";
import { AssetGrid } from "@/components/assets/asset-grid";
import { AssetFilterBar } from "@/components/assets/asset-filter-bar";
import { AssetFacetPanel } from "@/components/assets/asset-facet-panel";
import { AssetSelectionBar } from "@/components/assets/asset-selection-bar";
import { DensityControl, useGridSize } from "@/components/assets/density-control";
import { useSelection } from "@/components/assets/use-selection";
import { AssetSearchBar } from "@/components/assets/asset-search-bar";
import { useAssetLibrary } from "@/components/assets/use-asset-library";
import { useBrandStore, useCan } from "@/lib/stores/brand-store";
import { DEFAULT_FILTERS, activeFilterCount, parseFilters, toUrlParams, type AssetFilters } from "./filters";

export default function AssetsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
      <Library />
    </Suspense>
  );
}

function Library() {
  const brand = useBrandStore((s) => s.active);
  const brandsLoaded = useBrandStore((s) => s.loaded);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const [uploadOpen, setUploadOpen] = useState(false);
  // A Viewer browses and downloads: no upload, no selection for bulk edits.
  const canEdit = useCan("edit");
  const [gridSize, setGridSize] = useGridSize();

  const filters = useMemo(() => parseFilters(new URLSearchParams(searchParams.toString())), [searchParams]);
  const query = useMemo(() => toUrlParams(filters).toString(), [filters]);
  const lib = useAssetLibrary(brand?.id, filters);

  // Every change rewrites the URL (a view can be shared or reloaded); the data follows the URL.
  const update = useCallback(
    (patch: Partial<AssetFilters>) => {
      const next = toUrlParams({ ...filters, ...patch }).toString();
      router.replace(next ? `${pathname}?${next}` : pathname, { scroll: false });
    },
    [filters, pathname, router],
  );
  const clear = useCallback(() => update({ ...DEFAULT_FILTERS, sort: filters.sort }), [update, filters.sort]);
  const setSearch = useCallback((search: string) => update({ search }), [update]);

  // Selection: kept while more pages load, cleared when the filters change.
  const orderedIds = useMemo(() => lib.assets.map((a) => a.id), [lib.assets]);
  const sel = useSelection(orderedIds, query);
  const onSelect = useCallback((a: { id: string }, shift: boolean) => sel.select(a.id, shift), [sel]);
  const selectedAssets = useMemo(() => lib.assets.filter((a) => sel.selected.has(a.id)), [lib.assets, sel.selected]);

  // Infinite scroll: ask for the next page when the end of the grid nears the screen.
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasMore, isFetchingMore, loadMore } = lib;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && !isFetchingMore && loadMore(), { rootMargin: "800px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, isFetchingMore, loadMore, lib.assets.length]);

  if (!brand) return <p className="text-sm text-muted-foreground">{brandsLoaded ? "No brand selected." : "Loading…"}</p>;

  const filtering = activeFilterCount(filters) > 0;
  const empty = filtering ? "No assets match these filters." : canEdit ? "No assets in the library yet. Upload some to get started." : "No assets in the library yet.";

  return (
    <div className="mx-auto max-w-[1600px] space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Assets</h2>
        </div>
        <div className="flex items-center gap-2">
          <Button asChild variant="outline">
            <Link href="/assets/events">
              <CalendarDays className="mr-1.5 h-4 w-4" aria-hidden />
              Events
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/assets/people">
              <Users className="mr-1.5 h-4 w-4" aria-hidden />
              People
            </Link>
          </Button>
          {canEdit && (
            <Button variant={uploadOpen ? "secondary" : "outline"} aria-expanded={uploadOpen} onClick={() => setUploadOpen((o) => !o)}>
              <Upload className="mr-1.5 h-4 w-4" aria-hidden />
              Upload
            </Button>
          )}
        </div>
      </div>

      {canEdit && uploadOpen && <UploadZone brandId={brand.id} onUploaded={() => void queryClient.invalidateQueries({ queryKey: ["assets"] })} />}

      <AssetSearchBar value={filters.search} onChange={setSearch} />

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <AssetFacetPanel facets={lib.facets} filters={filters} onChange={update} onClear={clear} />
        <div className="min-w-0 flex-1 space-y-3">
          <AssetFilterBar filters={filters} facets={lib.facets} brandId={brand.id} onChange={update} onClear={clear} total={lib.total} shown={lib.assets.length} loading={lib.isLoading} />
          {lib.assets.length > 0 && (
            <div className="flex items-center gap-2">
              {canEdit && (
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={sel.selectAll}>
                  Select all loaded ({lib.assets.length.toLocaleString("en-US")})
                </Button>
              )}
              {sel.selected.size > 0 && (
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={sel.clear}>
                  Clear
                </Button>
              )}
              <div className="ml-auto">
                <DensityControl value={gridSize} onChange={setGridSize} />
              </div>
            </div>
          )}
          {lib.error ? (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
              <span>{lib.error.message}</span>
              <Button size="sm" variant="outline" onClick={lib.retry}>
                Try again
              </Button>
            </div>
          ) : (
            <AssetGrid size={gridSize} assets={lib.assets} query={query} hasMore={lib.hasMore} emptyMessage={lib.isLoading ? "Loading…" : empty} selected={sel.selected} onSelect={onSelect} />
          )}
          {canEdit && selectedAssets.length > 0 && <AssetSelectionBar brandId={brand.id} assets={selectedAssets} onClear={sel.clear} />}
          {lib.hasMore && (
            <div ref={sentinel} className="flex justify-center py-4">
              <Button variant="outline" size="sm" onClick={lib.loadMore} disabled={lib.isFetchingMore}>
                {lib.isFetchingMore && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
                {lib.isFetchingMore ? "Loading…" : "Load more"}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
