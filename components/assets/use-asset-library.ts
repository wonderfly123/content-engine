"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { PAGE_SIZE, toApiParams, type AssetFilters } from "@/app/(brand)/assets/filters";
import type { AssetRow } from "./asset-card";
import type { PanelConfig } from "@/lib/assets/tag-vocabulary";

export interface FacetCount {
  value: string;
  count: number;
}

export interface FacetEvent {
  id: string;
  name: string;
  month: string | null;
  client: string | null;
  eventType: string | null;
  usageRights: string | null;
  count: number;
}

/** The option lists of the panel; any list may be missing on an older server, so readers default to empty. */
export interface FacetLists {
  kinds: FacetCount[];
  events: FacetEvent[];
  /** People of the brand tagged in the matching assets; absent on an older server. */
  people?: Array<{ id: string; name: string; count: number }>;
  tags: FacetCount[];
  /** The brand's fixed-list tags under their group headings (config order); absent on an older server. */
  tagGroups?: Array<{ group: string; tags: FacetCount[] }>;
  clients?: FacetCount[];
  eventTypes?: FacetCount[];
  orientations?: FacetCount[];
  sources?: FacetCount[];
  rights?: FacetCount[];
  usability?: FacetCount[];
}

/** Counts for the filter panel: each group counted with the other filters, plus what exists with no filters. */
export interface AssetFacets extends FacetLists {
  /** What the brand's whole library has (counts unfiltered); decides which groups and options are listed. Absent on an older server. */
  available?: FacetLists;
  picked?: number;
  /** Finished videos among the other filters' matches (shown even at 0). */
  finished?: number;
  /** Posted assets among the other filters' matches (shown even at 0). */
  posted?: number;
  /** Assets whose tagging failed (hidden from the library by default). */
  needsTagging?: number;
  /** The brand's filter panel changes; null for the standard panel, absent on an older server. */
  panel?: PanelConfig | null;
}

export interface AssetPage {
  assets: AssetRow[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  facets?: AssetFacets;
}

async function fetchAssets(params: URLSearchParams, signal?: AbortSignal): Promise<AssetPage> {
  const res = await fetch(`/api/assets?${params.toString()}`, { signal });
  if (!res.ok) throw new Error(res.status === 400 ? "That filter combination was not understood." : "Could not load assets.");
  const body = (await res.json()) as Partial<AssetPage>;
  return {
    assets: (body.assets ?? []).map((a) => ({ ...a, tags: a.tags ?? [] })),
    total: body.total ?? 0,
    limit: body.limit ?? PAGE_SIZE,
    offset: body.offset ?? 0,
    hasMore: Boolean(body.hasMore),
    facets: body.facets,
  };
}

/** The listing, one server page at a time, and (separately, so paging never recounts) the sidebar counts. */
export function useAssetLibrary(brandId: string | undefined, filters: AssetFilters) {
  const key = brandId ? toApiParams(brandId, filters, { limit: PAGE_SIZE, offset: 0 }).toString() : "";

  const list = useInfiniteQuery({
    queryKey: ["assets", "list", key],
    enabled: Boolean(brandId),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => fetchAssets(toApiParams(brandId as string, filters, { limit: PAGE_SIZE, offset: pageParam }), signal),
    getNextPageParam: (last) => (last.hasMore ? last.offset + last.assets.length : undefined),
    staleTime: 10_000,
    // While the AI is still tagging what is on screen, look again; stop polling once many pages are loaded.
    refetchInterval: (q) => {
      const pages = q.state.data?.pages ?? [];
      const tagging = pages.some((p) => p.assets.some((a) => a.describeStatus === "pending"));
      return tagging && pages.length <= 3 ? 10_000 : false;
    },
  });

  const facets = useQuery({
    queryKey: ["assets", "facets", brandId ?? "", key],
    enabled: Boolean(brandId),
    queryFn: async ({ signal }) => (await fetchAssets(toApiParams(brandId as string, filters, { limit: 1, offset: 0, facets: true }), signal)).facets ?? null,
    // Keep the last panel on screen while new counts load (same brand only), so it neither flashes nor jumps.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === (brandId ?? "") ? prev : undefined),
    staleTime: 30_000,
  });

  const pages = list.data?.pages ?? [];
  return {
    assets: pages.flatMap((p) => p.assets),
    total: pages[0]?.total ?? 0,
    facets: facets.data ?? null,
    isLoading: list.isLoading,
    error: list.error as Error | null,
    hasMore: Boolean(list.hasNextPage),
    isFetchingMore: list.isFetchingNextPage,
    loadMore: () => void list.fetchNextPage(),
    retry: () => void list.refetch(),
  };
}
