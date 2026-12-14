"use client";

import { useCallback, useMemo } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { CutCover } from "@/components/organic/cut-cover";
import { DayTimeline } from "@/components/organic/day-timeline";
import { TimelineTile } from "@/components/organic/plan/plan-tile";
import { ProfileGrid } from "@/components/organic/profile-grid";
import { ScheduledPanel } from "@/components/organic/scheduled-panel";
import { useBrandStore, useCan } from "@/lib/stores/brand-store";
import { gridTiles, pickSelected, toScheduledItems, type ScheduledItem } from "@/lib/instagram/grid";
import { cutsKey, fetchCuts, fetchPosts, gridQueryOptions, liveNoteOf, postsKey } from "@/lib/instagram/grid-client";
import { laneWeeks, localDay, spanDays } from "@/lib/reels/plan-layout";
import { localDayOf, postCaption, postCollaborators, postLanes, postMark, postName, shortTime, statusMark } from "@/lib/calendar/post-view";
import type { PlaceMark } from "@/lib/reels/plan-layout";

type TimelineItem = ScheduledItem & { mark: PlaceMark };

/**
 * The Scheduled page, laid out like the Plan page: every post still to go out on a day-by-day timeline (Feed and
 * Trial lanes, the same tiles), then the profile grid with them in place and the selected post. Read-only placement:
 * a time is changed in the post's panel.
 */
export function ScheduledView() {
  const brand = useBrandStore((s) => s.active);
  const brandId = typeof brand?.id === "string" && /^[0-9a-f-]{36}$/i.test(brand.id) ? brand.id : undefined;
  const canApprove = useCan("approve");
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const qc = useQueryClient();
  const wanted = search.get("post");

  const postsQ = useQuery({ queryKey: postsKey(brandId), queryFn: () => fetchPosts(brandId!), enabled: Boolean(brandId), refetchInterval: 60_000 });
  const cutsQ = useQuery({ queryKey: cutsKey(brand?.slug), queryFn: () => fetchCuts(brand!.slug), enabled: Boolean(brand?.slug) });
  const gridQ = useQuery(gridQueryOptions(brandId));

  const select = useCallback((id: string) => {
    const sp = new URLSearchParams(search.toString());
    sp.set("post", id);
    router.replace(`${pathname}?${sp.toString()}`, { scroll: false });
  }, [router, pathname, search]);
  const changed = () => {
    for (const key of ["ig-scheduled-posts", "reels", "organic-reels", "organic-posts", "calendar-posts", "calendar-total"]) void qc.invalidateQueries({ queryKey: [key] });
  };

  const items = useMemo<TimelineItem[]>(
    () => toScheduledItems(postsQ.data ?? [], cutsQ.data ?? []).map((i) => ({ ...i, mark: postMark(i.post, i.cut) })),
    [postsQ.data, cutsQ.data],
  );
  const today = localDay();
  const days = useMemo(() => spanDays(items.map((i) => localDayOf(i.post.scheduledFor)), today), [items, today]);
  const lanes = useMemo(() => postLanes(items), [items]);
  const weeks = useMemo(() => laneWeeks(days, lanes), [days, lanes]);

  if (!brand || postsQ.isLoading || cutsQ.isLoading) return <Skeleton className="h-96 w-full" />;

  const selected = pickSelected(items, wanted) as TimelineItem | null;
  const grid = gridQ.data ?? null;
  const tiles = gridTiles(items, grid?.live ?? []);
  const draftThumbs = grid?.draftThumbs ?? {};

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 p-0 md:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/organic" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Organic social</Link>
          <h1 className="text-2xl font-semibold">Scheduled</h1>
        </div>
        {items.length > 0 && (
          <p className="text-sm text-muted-foreground"><span className="font-medium tabular-nums text-foreground">{items.length}</span> still to go out</p>
        )}
      </header>

      {postsQ.isError && <p className="text-sm text-destructive">Couldn&apos;t load the scheduled posts.</p>}
      {!postsQ.isError && items.length === 0 && (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            Nothing is scheduled for {brand.name}. Approve a post in <Link href="/instagram/final" className="underline underline-offset-2">Final review</Link> to schedule it.
          </CardContent>
        </Card>
      )}

      {items.length > 0 && selected && (
        <>
          <DayTimeline<TimelineItem>
            label="Scheduled timeline"
            days={days}
            weeks={weeks}
            lanes={lanes}
            keyOf={(i) => i.post.id}
            renderTile={(i) => (
              <TimelineTile
                cover={<CutCover cut={i.cut} fallbackThumb={draftThumbs[i.post.draftId]} />}
                name={postName(i.post, i.cut)}
                mark={i.mark}
                time={shortTime(i.post.scheduledFor)}
                caption={postCaption(i.post, i.cut) || undefined}
                collabs={postCollaborators(i.post, i.cut).length}
                status={statusMark(i.post.status)}
                selected={i.post.id === selected.post.id}
                onSelect={() => select(i.post.id)}
              />
            )}
          />

          <div className="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <section className="flex flex-col gap-2" aria-label="Profile grid">
              <h2 className="text-sm font-medium">Profile grid</h2>
              <ProfileGrid
                tiles={tiles}
                selectedId={selected.post.id}
                onSelect={select}
                draftThumbs={draftThumbs}
                liveNote={liveNoteOf(gridQ)}
                scheduledCount={tiles.filter((t) => t.kind === "scheduled").length}
                handle={grid?.username ?? null}
                profile={grid?.profile ?? null}
              />
            </section>
            <ScheduledPanel
              key={selected.post.id}
              post={selected.post}
              cut={selected.cut}
              fallbackThumb={draftThumbs[selected.post.draftId]}
              canApprove={canApprove}
              onChanged={changed}
            />
          </div>
        </>
      )}
    </div>
  );
}
