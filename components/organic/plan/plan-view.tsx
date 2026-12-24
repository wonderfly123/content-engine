"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { useBrandStore, useCan } from "@/lib/stores/brand-store";
import { plannedItems, toScheduledItems } from "@/lib/instagram/grid";
import { CutDrawer } from "@/components/organic/cut-drawer";
import { ScheduledPanel, type PanelPost } from "@/components/organic/scheduled-panel";
import { cutsByPost, localDayOf } from "@/lib/calendar/post-view";
import { cutsKey, fetchCuts, fetchPosts, gridQueryOptions, liveNoteOf, postsKey } from "@/lib/instagram/grid-client";
import { cutFromParams, withCut } from "@/lib/reels/cut-display";
import { canOpen } from "@/lib/reels/review-lists";
import { planInstant, type CutPlan } from "@/lib/reels/plan";
import {
  dropPlan, laneWeeks, localDay, plannedCuts, planProblems, spanDays, unplannedCuts, type Lane, type PlanProblem,
} from "@/lib/reels/plan-layout";
import { planEntryLanes } from "@/lib/reels/plan-entries";
import { FinalReviewTabs } from "../final-review-tabs";
import { ClaudePlanPrompt } from "./claude-plan-prompt";
import { PlanGrid } from "./plan-grid";
import { PlanPanel } from "./plan-panel";
import { PlanTray } from "./plan-tray";
import { PlanTimeline } from "./plan-timeline";
import { ScheduleAll } from "./schedule-all";
import { useAddToPlan, useSetPlan } from "./use-plan";

/** Days after the last planned or scheduled one, to drag a post onto; and the days shown when nothing is planned yet. */
const ROOM_AFTER = 7;
const EMPTY_DAYS = 21;

/**
 * The Plan page: many cuts from Final review laid out on dates before anything is scheduled. The timeline is the main
 * picture; under it the grid as of a chosen day and the selected post. Cuts with no plan yet are the strip above the timeline.
 * Schedule all puts the plan on the calendar. Posts already scheduled are on the timeline and the grid too.
 */
export function PlanView() {
  const brand = useBrandStore((s) => s.active);
  const brandsLoaded = useBrandStore((s) => s.loaded);
  const brandId = typeof brand?.id === "string" && /^[0-9a-f-]{36}$/i.test(brand.id) ? brand.id : undefined;
  const canEdit = useCan("edit");
  const canApprove = useCan("approve");
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const selectedRef = cutFromParams(search);

  const cutsQ = useQuery({ queryKey: cutsKey(brand?.slug), queryFn: () => fetchCuts(brand!.slug), enabled: Boolean(brand?.slug), refetchInterval: 30_000 });
  const postsQ = useQuery({ queryKey: postsKey(brandId), queryFn: () => fetchPosts(brandId!), enabled: Boolean(brandId), refetchInterval: 60_000 });
  const gridQ = useQuery(gridQueryOptions(brandId));
  const setPlan = useSetPlan(brand?.slug);
  const addToPlan = useAddToPlan(brand?.slug);

  const today = localDay();
  const cuts = useMemo(() => cutsQ.data ?? [], [cutsQ.data]);
  const planned = useMemo(() => plannedCuts(cuts), [cuts]);
  const tray = useMemo(() => unplannedCuts(cuts), [cuts]);
  const scheduledItems = useMemo(() => toScheduledItems(postsQ.data ?? [], cuts), [postsQ.data, cuts]);
  // Only today's and later scheduled posts go on the timeline: an old failed one would stretch it back and push today off screen.
  const upcoming = useMemo(() => scheduledItems.filter((i) => localDayOf(i.post.scheduledFor) >= today), [scheduledItems, today]);
  const lanes = useMemo(() => planEntryLanes(planned, upcoming), [planned, upcoming]);
  const days = useMemo(() => spanDays([...lanes.keys()], today, { after: ROOM_AFTER, emptyDays: EMPTY_DAYS }), [lanes, today]);
  const problems = useMemo(() => {
    const now = new Date();
    return new Map<string, PlanProblem[]>(planned.map((c) => [c.ref, planProblems(c, planned, now)]));
  }, [planned]);
  const selected = planned.find((c) => c.ref === selectedRef) ?? null;
  const [asOfChoice, setAsOf] = useState<string | null>(null);
  // A scheduled post picked on the grid: it opens beside the grid, where a planned one does.
  const [openPostId, setOpenPostId] = useState<string | null>(null);
  const openPost = (postsQ.data ?? []).find((p) => p.id === openPostId) ?? null;
  const qc = useQueryClient();
  const refreshPosts = () => { void qc.invalidateQueries({ queryKey: postsKey(brandId) }); void qc.invalidateQueries({ queryKey: ["reels"] }); };
  const asOf = asOfChoice ?? selected?.plan.date ?? planned[0]?.plan.date ?? today;
  // Picking a post keeps the grid where it is; it moves forward only when the post is later than the day shown (not on the grid yet).
  const keepInView = useCallback((day: string) => setAsOf(day > asOf ? day : asOf), [asOf]);

  const select = useCallback((ref: string | null) => {
    setOpenPostId(null);
    const q = withCut(search, ref);
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
    const cut = ref ? planned.find((c) => c.ref === ref) : null;
    if (cut) keepInView(cut.plan.date);
  }, [router, pathname, search, planned, keepInView]);

  const openScheduled = (id: string) => {
    setOpenPostId(id);
    const post = scheduledItems.find((i) => i.post.id === id)?.post;
    if (post) keepInView(localDayOf(post.scheduledFor));
  };

  const save = (ref: string, plan: CutPlan | null) => setPlan.mutate({ ref, plan });
  const removeFromPlan = (ref: string) => { save(ref, null); if (ref === selectedRef) select(null); };
  const drop = (ref: string, date: string, lane: Lane) => {
    const cut = cuts.find((c) => c.ref === ref);
    if (!cut) return;
    const moved = dropPlan(cut, date, lane);
    if (!moved.ok) { toast.error(moved.problem); return; }
    if ("droppedCollabs" in moved && moved.droppedCollabs) toast("Collaborators taken off: a trial Reel can't have them.");
    save(ref, moved.plan);
    if (!cut.plan) select(ref);
  };

  const plannedGrid = useMemo(() => plannedItems(cuts, planInstant), [cuts]);
  // A cut opened from the strip, in the drawer. It closes by itself when the cut leaves Final review (deleted, scheduled).
  const [drawerRef, setDrawerRef] = useState<string | null>(null);
  const drawerCut = cuts.find((c) => c.ref === drawerRef && c.stage === "final_review" && canOpen(c)) ?? null;
  useEffect(() => {
    if (drawerRef && cutsQ.data && !drawerCut) setDrawerRef(null);
  }, [drawerRef, cutsQ.data, drawerCut]);
  const isLoading = (!brandsLoaded || Boolean(brand?.slug)) && cutsQ.isPending;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 p-0 md:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/organic" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Organic social</Link>
          <h1 className="text-2xl font-semibold">Final review</h1>
          <FinalReviewTabs active="plan" />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {canEdit && <ClaudePlanPrompt brandName={brand?.name ?? "this brand"} />}
          {planned.length + tray.length + upcoming.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {planned.length + tray.length > 0 && (
                <>
                  <span className="font-medium tabular-nums text-foreground">{planned.length}</span> of{" "}
                  <span className="tabular-nums">{planned.length + tray.length}</span> in Final review planned
                </>
              )}
              {planned.length + tray.length > 0 && upcoming.length > 0 && <span aria-hidden="true"> · </span>}
              {upcoming.length > 0 && <><span className="font-medium tabular-nums text-foreground">{upcoming.length}</span> scheduled</>}
            </p>
          )}
          {canApprove && planned.length > 0 && <ScheduleAll cuts={planned} />}
        </div>
      </header>

      {isLoading && (
        <Card><CardContent className="p-8 text-center text-sm text-muted-foreground">Loading cuts…</CardContent></Card>
      )}

      {!isLoading && (
        <>
          {planned.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {tray.length > 0
                ? `Nothing is planned for ${brand?.name ?? "this brand"} yet. Drag a cut from the strip onto a day, or press Plan all.`
                : `There are no cuts in Final review for ${brand?.name ?? "this brand"} yet.${scheduledItems.length > 0 ? " Posts already scheduled are on the timeline." : ""}`}
            </p>
          )}
          <PlanTray cuts={tray} planned={planned} canEdit={canEdit} onOpen={setDrawerRef} onAdd={(c) => addToPlan(c, planned)} onRemove={removeFromPlan} />
          <PlanTimeline
            days={days}
            weeks={laneWeeks(days, lanes)}
            lanes={lanes}
            cuts={cuts}
            draftThumbs={gridQ.data?.draftThumbs ?? {}}
            problemsOf={(ref) => problems.get(ref) ?? []}
            selectedRef={openPost ? null : selectedRef}
            selectedPostId={openPost?.id ?? null}
            canEdit={canEdit}
            onSelect={select}
            onOpenPost={openScheduled}
            onDrop={drop}
          />

          <div className="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <PlanGrid
              asOf={asOf}
              onAsOf={setAsOf}
              days={days}
              scheduled={scheduledItems}
              planned={plannedGrid}
              live={gridQ.data?.live ?? []}
              draftThumbs={gridQ.data?.draftThumbs ?? {}}
              liveNote={liveNoteOf(gridQ)}
              handle={gridQ.data?.username ?? null}
              selectedRef={selectedRef}
              selectedPostId={openPost?.id ?? null}
              onSelect={select}
              onOpenPost={setOpenPostId}
            />
            {openPost ? (
              <ScheduledPanel
                key={openPost.id}
                post={openPost as PanelPost}
                cut={cutsByPost(cuts).get(openPost.id) ?? null}
                fallbackThumb={gridQ.data?.draftThumbs?.[openPost.draftId]}
                canApprove={canApprove}
                onChanged={refreshPosts}
              />
            ) : selected && brand ? (
              <PlanPanel
                key={selected.ref}
                cut={selected}
                problems={problems.get(selected.ref) ?? []}
                slug={brand.slug}
                canEdit={canEdit}
                canApprove={canApprove}
                onSave={(plan) => save(selected.ref, plan)}
                onRemove={() => removeFromPlan(selected.ref)}
              />
            ) : (
              <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                {planned.length + scheduledItems.length ? "Pick a post on the timeline or the grid to see and change it." : "Planned posts show here when you pick one."}
              </p>
            )}
          </div>
        </>
      )}
      <CutDrawer cut={drawerCut} onClose={() => setDrawerRef(null)} onDone={refreshPosts} />
    </div>
  );
}
