"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { useBrandStore, useCan } from "@/lib/stores/brand-store";
import { plannedItems, toScheduledItems } from "@/lib/instagram/grid";
import { cutsKey, fetchCuts, fetchPosts, gridQueryOptions, liveNoteOf, postsKey } from "@/lib/instagram/grid-client";
import { cutFromParams, withCut } from "@/lib/reels/cut-display";
import { planInstant, type CutPlan } from "@/lib/reels/plan";
import {
  dayLanes, isPictureCut, localDay, movePlan, newPlan, nextFreeFeedDay, planDays, plannedCuts, planProblems, planWeeks, unplannedCuts, type Lane, type PlanProblem,
} from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { FinalReviewTabs } from "../final-review-tabs";
import { PlanGrid } from "./plan-grid";
import { PlanPanel } from "./plan-panel";
import { PlanTimeline } from "./plan-timeline";
import { PlanTray } from "./plan-tray";
import { ScheduleAll } from "./schedule-all";
import { useSetPlan } from "./use-plan";

/** Days after the last planned one, to drag a post onto; and the days shown when nothing is planned yet. */
const ROOM_AFTER = 7;
const EMPTY_DAYS = 21;

/**
 * The Plan page: many cuts from Final review laid out on dates before anything is scheduled. The timeline is the main
 * picture; under it the grid as of a chosen day and the selected post; then the cuts not planned yet. Schedule all puts
 * the plan on the calendar.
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

  const today = localDay();
  const cuts = useMemo(() => cutsQ.data ?? [], [cutsQ.data]);
  const planned = useMemo(() => plannedCuts(cuts), [cuts]);
  const tray = useMemo(() => unplannedCuts(cuts), [cuts]);
  const days = useMemo(() => planDays(planned, today, { after: ROOM_AFTER, emptyDays: EMPTY_DAYS }), [planned, today]);
  const problems = useMemo(() => {
    const now = new Date();
    return new Map<string, PlanProblem[]>(planned.map((c) => [c.ref, planProblems(c, planned, now)]));
  }, [planned]);
  const selected = planned.find((c) => c.ref === selectedRef) ?? null;
  const [asOfChoice, setAsOf] = useState<string | null>(null);
  const asOf = asOfChoice ?? selected?.plan.date ?? planned[0]?.plan.date ?? today;

  const select = useCallback((ref: string | null) => {
    const q = withCut(search, ref);
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
    const cut = ref ? planned.find((c) => c.ref === ref) : null;
    if (cut) setAsOf(cut.plan.date);
  }, [router, pathname, search, planned]);

  const save = (ref: string, plan: CutPlan | null) => setPlan.mutate({ ref, plan });
  const drop = (ref: string, date: string, lane: Lane) => {
    const cut = cuts.find((c) => c.ref === ref);
    if (!cut) return;
    const moved = cut.plan ? movePlan(cut.plan, date, lane, isPictureCut(cut)) : newPlan(cut, date, lane);
    if (!moved.ok) { toast.error(moved.problem); return; }
    if ("droppedCollabs" in moved && moved.droppedCollabs) toast("Collaborators taken off: a trial Reel can't have them.");
    save(ref, moved.plan);
    if (!cut.plan) select(ref);
  };
  const add = (cut: ReelCutView) => {
    const p = newPlan(cut, nextFreeFeedDay(planned, today), "feed");
    if (!p.ok) { toast.error(p.problem); return; }
    save(cut.ref, p.plan);
    toast.success(`Planned for ${p.plan.date}`);
  };

  const scheduledItems = useMemo(() => toScheduledItems(postsQ.data ?? [], cuts), [postsQ.data, cuts]);
  const plannedGrid = useMemo(() => plannedItems(cuts, planInstant), [cuts]);
  const isLoading = (!brandsLoaded || Boolean(brand?.slug)) && cutsQ.isPending;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 p-0 md:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/organic" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Organic social</Link>
          <h1 className="text-2xl font-semibold">Final review</h1>
          <FinalReviewTabs active="plan" />
        </div>
        <div className="flex items-center gap-3">
          {planned.length + tray.length > 0 && (
            <p className="text-sm text-muted-foreground">
              <span className="font-medium tabular-nums text-foreground">{planned.length}</span> of{" "}
              <span className="tabular-nums">{planned.length + tray.length}</span> in Final review planned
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
              Nothing is planned for {brand?.name ?? "this brand"} yet. Drag a cut from Final review below onto a day, or press Add to plan.
            </p>
          )}
          <PlanTimeline
            days={days}
            weeks={planWeeks(days, planned)}
            lanes={dayLanes(planned)}
            problemsOf={(ref) => problems.get(ref) ?? []}
            selectedRef={selectedRef}
            canEdit={canEdit}
            onSelect={select}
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
              onSelect={select}
            />
            {selected && brand ? (
              <PlanPanel
                key={selected.ref}
                cut={selected}
                problems={problems.get(selected.ref) ?? []}
                slug={brand.slug}
                canEdit={canEdit}
                canApprove={canApprove}
                onSave={(plan) => save(selected.ref, plan)}
                onRemove={() => { save(selected.ref, null); select(null); }}
              />
            ) : (
              <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                {planned.length ? "Pick a post on the timeline or the grid to see and change it." : "Planned posts show here when you pick one."}
              </p>
            )}
          </div>

          <PlanTray cuts={tray} canEdit={canEdit} onAdd={add} />
        </>
      )}
    </div>
  );
}
