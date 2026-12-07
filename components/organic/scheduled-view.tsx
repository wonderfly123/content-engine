"use client";

import { useCallback } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Cover } from "@/components/organic/cut-cover";
import { PhonePreview } from "@/components/organic/phone-preview";
import { ProfileGrid } from "@/components/organic/profile-grid";
import { useBrandStore } from "@/lib/stores/brand-store";
import { cn } from "@/lib/utils";
import { gridTiles, pickSelected, toScheduledItems, type LiveTile, type ScheduledPost } from "@/lib/instagram/grid";
import type { ReelCutView } from "@/lib/reels/stores/types";

interface GridData {
  username: string | null;
  live: LiveTile[];
  liveError: string | null;
  draftThumbs: Record<string, string>;
}

async function fetchPosts(brandId: string): Promise<ScheduledPost[]> {
  const params = new URLSearchParams({ brandId, limit: "100", status: "queued,publishing,failed", channel: "instagram" });
  const res = await fetch(`/api/posts?${params.toString()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { data: { posts: ScheduledPost[] } | null }).data?.posts ?? [];
}

async function fetchCuts(slug: string): Promise<ReelCutView[]> {
  const res = await fetch(`/api/reels?brand=${encodeURIComponent(slug)}`, { cache: "no-store" });
  // Without the cuts the posts still show, with their draft's picture.
  if (!res.ok) return [];
  return ((await res.json()) as { cuts: ReelCutView[] }).cuts;
}

async function fetchGrid(brandId: string): Promise<GridData | null> {
  const res = await fetch(`/api/instagram/grid?brandId=${encodeURIComponent(brandId)}`, { cache: "no-store" });
  if (!res.ok) return null;
  return ((await res.json()) as { data: GridData }).data;
}

/** The Scheduled page: the selected post as it would look on Instagram, the profile grid with it in place, and every scheduled post. */
export function ScheduledView() {
  const brand = useBrandStore((s) => s.active);
  const brandId = typeof brand?.id === "string" && /^[0-9a-f-]{36}$/i.test(brand.id) ? brand.id : undefined;
  const router = useRouter();
  const qc = useQueryClient();
  const wanted = useSearchParams().get("post");

  const postsQ = useQuery({ queryKey: ["ig-scheduled-posts", brandId], queryFn: () => fetchPosts(brandId!), enabled: Boolean(brandId), refetchInterval: 60_000 });
  const cutsQ = useQuery({ queryKey: ["reels", brand?.slug], queryFn: () => fetchCuts(brand!.slug), enabled: Boolean(brand?.slug) });
  const gridQ = useQuery({ queryKey: ["ig-grid", brandId], queryFn: () => fetchGrid(brandId!), enabled: Boolean(brandId), staleTime: 60_000 });

  const select = useCallback((id: string) => router.replace(`/instagram/scheduled?post=${id}`, { scroll: false }), [router]);
  const changed = () => {
    for (const key of ["ig-scheduled-posts", "reels", "organic-reels", "organic-posts"]) qc.invalidateQueries({ queryKey: [key] });
  };

  if (!brand || postsQ.isLoading || cutsQ.isLoading) return <Skeleton className="h-96 w-full" />;

  const items = toScheduledItems(postsQ.data ?? [], cutsQ.data ?? []);
  const selected = pickSelected(items, wanted);
  const grid = gridQ.data ?? null;
  const tiles = gridTiles(items, grid?.live ?? []);
  const draftThumbs = grid?.draftThumbs ?? {};
  const liveNote = gridQ.isLoading ? null : grid ? grid.liveError : "Couldn't load your live Instagram posts right now.";

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 p-6">
      <header>
        <Link href="/organic" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Organic social</Link>
        <h1 className="text-2xl font-semibold">Scheduled</h1>
      </header>

      {postsQ.isError && <p className="text-sm text-destructive">Couldn't load the scheduled posts.</p>}
      {!postsQ.isError && items.length === 0 && (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            Nothing is scheduled for {brand.name}. Approve a post in <Link href="/instagram/final" className="underline underline-offset-2">Final review</Link> to schedule it.
          </CardContent>
        </Card>
      )}

      {items.length > 0 && selected && (
        <>
          <div className="flex gap-2 overflow-x-auto pb-1" role="list" aria-label="Scheduled posts">
            {items.map((i) => {
              const on = i.post.id === selected.post.id;
              const firstLine = (i.cut?.caption ?? i.post.caption ?? "").trim().split("\n")[0] ?? "";
              return (
                <button
                  key={i.post.id}
                  type="button"
                  role="listitem"
                  onClick={() => select(i.post.id)}
                  aria-current={on}
                  className={cn("flex w-56 shrink-0 gap-2 rounded-lg border bg-card p-2 text-left text-xs hover:bg-accent", on && "border-primary ring-1 ring-primary")}
                >
                  <span className="block aspect-[3/4] w-10 shrink-0 overflow-hidden rounded bg-muted">
                    <Cover item={i} fallbackThumb={draftThumbs[i.post.draftId]} />
                  </span>
                  <span className="min-w-0">
                    <b className="block truncate text-[12.5px]">{format(new Date(i.post.scheduledFor), "MMM d, h:mm a")}</b>
                    <span className="block truncate text-muted-foreground">{firstLine || i.cut?.title || "No caption"}</span>
                    {i.offGrid && <span className="block truncate text-muted-foreground">{i.offGrid}</span>}
                    {i.post.status === "failed" && <span className="block truncate text-destructive">Failed, not on the grid</span>}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="grid gap-8 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
            <PhonePreview
              key={selected.post.id}
              item={selected}
              handle={grid?.username ?? null}
              brandName={brand.name}
              fallbackThumb={draftThumbs[selected.post.draftId]}
              onChanged={changed}
            />
            <div className="mx-auto w-full max-w-md lg:mx-0">
              <h2 className="mb-2 text-sm font-medium">Profile grid</h2>
              <ProfileGrid
                tiles={tiles}
                selectedId={selected.post.id}
                onSelect={select}
                draftThumbs={draftThumbs}
                liveNote={liveNote}
                scheduledCount={tiles.filter((t) => t.kind === "scheduled").length}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
