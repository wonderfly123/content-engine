"use client";

import { useCallback, useMemo } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { CalendarRange } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarToolbar, viewOf, type CalendarView } from "@/components/calendar/calendar-toolbar";
import { DayView } from "@/components/calendar/day-view";
import { MonthView } from "@/components/calendar/month-view";
import { WeekView } from "@/components/calendar/week-view";
import type { CalendarPost, PlannedCut } from "@/components/calendar/post-tile";
import { CALENDAR_POSTS, CALENDAR_TOTAL, useCalendarData } from "@/components/calendar/use-calendar";
import { ScheduledPanel } from "@/components/organic/scheduled-panel";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useBrandStore, useCan } from "@/lib/stores/brand-store";
import { getOptimalTimes } from "@/lib/calendar/optimal-times";
import { dateOf } from "@/lib/calendar/views";
import { localDayOf, postName, scheduledSummary } from "@/lib/calendar/post-view";
import { fetchPosts, gridQueryOptions, postsKey } from "@/lib/instagram/grid-client";
import { planHref } from "@/lib/calendar/plan-lists";

export default function CalendarPage() {
  const brand = useBrandStore((s) => s.active);
  const brandsLoaded = useBrandStore((s) => s.loaded);
  // Moving a post to a new time is a brand admin's. Everyone else can look.
  const canApprove = useCan("approve");
  const router = useRouter();
  const searchParams = useSearchParams();
  const qc = useQueryClient();

  const view = viewOf(searchParams.get("view"));
  const dateParam = searchParams.get("date");
  const date = useMemo(() => dateOf(dateParam), [dateParam]);
  const openId = searchParams.get("post");

  const data = useCalendarData(brand ?? null, view, date);
  const optimalSlots = useMemo(() => getOptimalTimes({ heatmap: null, channel: "instagram", format: "reel" }), []);
  // A post asked for that is outside the dates in view (an old Scheduled link): look in every post still to go out.
  const inRange = data.posts.find((p) => p.id === openId) ?? null;
  const queuedQ = useQuery({ queryKey: postsKey(data.brandId), queryFn: () => fetchPosts(data.brandId!), enabled: Boolean(data.brandId && openId && !inRange) });
  const open = inRange ?? (queuedQ.data?.find((p) => p.id === openId) as CalendarPost | undefined) ?? null;
  // The drafts' own pictures, for posts with no cut behind them: read only when a card or the panel needs them.
  const gridQ = useQuery({ ...gridQueryOptions(data.brandId), enabled: Boolean(data.brandId) && (view === "day" || Boolean(open)) });
  const draftThumbs = gridQ.data?.draftThumbs ?? {};

  const updateParams = useCallback(
    (next: { view?: CalendarView; date?: Date; post?: string | null }) => {
      const sp = new URLSearchParams(searchParams.toString());
      if (next.view) sp.set("view", next.view);
      if (next.date) sp.set("date", localDayOf(next.date));
      if (next.post !== undefined) {
        if (next.post) sp.set("post", next.post);
        else sp.delete("post");
      }
      router.replace(`/calendar?${sp.toString()}`, { scroll: false });
    },
    [router, searchParams],
  );

  const refresh = useCallback(() => {
    for (const key of [CALENDAR_POSTS, CALENDAR_TOTAL, "ig-scheduled-posts", "reels", "organic-reels", "organic-posts"]) void qc.invalidateQueries({ queryKey: [key] });
  }, [qc]);

  const handleReschedule = useCallback(
    async (postId: string, when: Date) => {
      const res = await fetch(`/api/posts/${postId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scheduledFor: when.toISOString() }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        toast.error(j?.error?.code === "past_target" ? "Pick a time in the future." : j?.error?.message ?? "Could not reschedule");
        return;
      }
      toast.success("Rescheduled");
      refresh();
    },
    [refresh],
  );

  const openPost = (p: CalendarPost) => updateParams({ post: p.id });
  // Planned cuts are read-only here: they open on the Plan page, where the date is changed.
  const openPlanned = (c: PlannedCut) => router.push(planHref(c.ref));
  const showDay = (d: Date) => updateParams({ view: "day", date: d });
  const openCut = open ? data.cutOf(open.id) : null;

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Calendar</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {data.total === null ? "Loading…" : scheduledSummary(data.total, data.last)}
          </p>
        </div>
        {/* Scheduled and posted are solid tiles; planned cuts are dashed and open on the Posting plan. */}
        <Button asChild variant="outline" size="sm" className="min-h-9 shrink-0">
          <Link href="/instagram/plan">
            <CalendarRange className="mr-1.5 h-4 w-4" aria-hidden="true" />Posting plan
          </Link>
        </Button>
      </div>

      <CalendarToolbar
        view={view}
        date={date}
        onViewChange={(v) => updateParams({ view: v })}
        onDateChange={(d) => updateParams({ date: d })}
      />

      {!brand && !brandsLoaded ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : !brand ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">No active brand</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">Pick a brand in the sidebar switcher to view its calendar.</p>
          </CardContent>
        </Card>
      ) : (
        <>
          {data.failed && <p className="text-sm text-destructive">Couldn&apos;t load the posts.</p>}
          {view === "month" && (
            <MonthView date={date} posts={data.posts} planned={data.planned} cutOf={data.cutOf} optimalSlots={optimalSlots} onOpen={openPost} onOpenPlanned={openPlanned} onDay={showDay} />
          )}
          {view === "week" && (
            <WeekView date={date} posts={data.posts} planned={data.planned} onOpenPlanned={openPlanned} cutOf={data.cutOf} optimalSlots={optimalSlots} onOpen={openPost} onDay={showDay}
              onReschedule={canApprove ? handleReschedule : undefined} />
          )}
          {view === "day" && (
            data.loading
              ? <p className="text-sm text-muted-foreground">Loading…</p>
              : <DayView date={date} posts={data.posts} planned={data.planned} cutOf={data.cutOf} draftThumbs={draftThumbs} onOpen={openPost} onOpenPlanned={openPlanned} />
          )}
        </>
      )}

      <Sheet open={Boolean(open)} onOpenChange={(o) => { if (!o) updateParams({ post: null }); }}>
        <SheetContent side="right" className="w-full overflow-y-auto p-0 sm:max-w-md">
          <SheetTitle className="sr-only">{open ? postName(open, openCut) : "Post"}</SheetTitle>
          <SheetDescription className="sr-only">The post, its time, caption and people.</SheetDescription>
          {open && (
            <ScheduledPanel
              key={open.id}
              post={open}
              cut={openCut}
              fallbackThumb={draftThumbs[open.draftId]}
              canApprove={canApprove}
              onChanged={refresh}
              className="rounded-none border-0 pt-12"
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
