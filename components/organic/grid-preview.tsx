"use client";

import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { ProfileGrid } from "@/components/organic/profile-grid";
import { gridTiles, toScheduledItems, withPendingCut } from "@/lib/instagram/grid";
import { cutsKey, fetchCuts, fetchGrid, fetchPosts, gridKey, postsKey } from "@/lib/instagram/grid-client";
import type { ReelMode } from "@/lib/reels/placement";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { useBrandStore } from "@/lib/stores/brand-store";

const MAX_TILES = 12;

/** Final review's small profile grid: where this reel would land among the scheduled and live posts, as the choices change. */
export function GridPreview({ cut, when, coverAt, mode }: { cut: ReelCutView; when: string; coverAt: number | null; mode: ReelMode }) {
  const brand = useBrandStore((s) => s.active);
  const brandId = typeof brand?.id === "string" && /^[0-9a-f-]{36}$/i.test(brand.id) ? brand.id : undefined;
  const postsQ = useQuery({ queryKey: postsKey(brandId), queryFn: () => fetchPosts(brandId!), enabled: Boolean(brandId), refetchInterval: 60_000 });
  const cutsQ = useQuery({ queryKey: cutsKey(brand?.slug), queryFn: () => fetchCuts(brand!.slug), enabled: Boolean(brand?.slug) });
  const gridQ = useQuery({ queryKey: gridKey(brandId), queryFn: () => fetchGrid(brandId!), enabled: Boolean(brandId), staleTime: 60_000 });

  if (!brandId || postsQ.isLoading || cutsQ.isLoading) return <Skeleton className="h-40 w-full max-w-xs" />;

  const { items, pending } = withPendingCut(toScheduledItems(postsQ.data ?? [], cutsQ.data ?? []), cut, { when, coverAt, mode });
  if (pending.offGrid) {
    return <p className="text-xs text-muted-foreground">Won't show on your profile grid ({pending.offGrid.replace(/^Not on the grid \(|\)$/g, "")}).</p>;
  }

  const grid = gridQ.data ?? null;
  const tiles = gridTiles(items, grid?.live ?? []);
  const liveNote = gridQ.isLoading ? null : grid ? grid.liveError : "Couldn't load your live Instagram posts right now.";
  const openOther = (id: string) => { if (id !== pending.post.id) window.open(`/instagram/scheduled?post=${id}`, "_blank", "noopener"); };

  return (
    <div className="flex max-w-xs flex-col gap-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">Where it lands on your grid</h3>
      <ProfileGrid
        tiles={tiles}
        selectedId={pending.post.id}
        onSelect={openOther}
        draftThumbs={grid?.draftThumbs ?? {}}
        liveNote={liveNote}
        scheduledCount={tiles.filter((t) => t.kind === "scheduled").length}
        maxTiles={MAX_TILES}
      />
    </div>
  );
}
