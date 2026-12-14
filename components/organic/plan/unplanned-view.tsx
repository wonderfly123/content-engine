"use client";

import { useMemo } from "react";
import Link from "next/link";
import { ArrowLeft, Plus } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useBrandStore, useCan } from "@/lib/stores/brand-store";
import { cutsKey, fetchCuts } from "@/lib/instagram/grid-client";
import { plannedCuts, unplannedCuts } from "@/lib/reels/plan-layout";
import { cn } from "@/lib/utils";
import { FinalReviewTabs } from "../final-review-tabs";
import { LazyCover, LIFT } from "./plan-tile";
import { useAddToPlan } from "./use-plan";
import { HoverTip } from "@/components/ui/hover-tip";

/**
 * The Not planned tab: the Final review cuts that have no plan yet, as a wrapping grid. Add to plan puts a cut on the
 * next free feed day; its day is then set on the Plan tab. Reads the same cuts query as the Plan page, so both share cache.
 */
export function UnplannedView() {
  const brand = useBrandStore((s) => s.active);
  const brandsLoaded = useBrandStore((s) => s.loaded);
  const canEdit = useCan("edit");
  const cutsQ = useQuery({ queryKey: cutsKey(brand?.slug), queryFn: () => fetchCuts(brand!.slug), enabled: Boolean(brand?.slug), refetchInterval: 30_000 });
  const addToPlan = useAddToPlan(brand?.slug);

  const cuts = useMemo(() => cutsQ.data ?? [], [cutsQ.data]);
  const planned = useMemo(() => plannedCuts(cuts), [cuts]);
  const unplanned = useMemo(() => unplannedCuts(cuts), [cuts]);
  const isLoading = (!brandsLoaded || Boolean(brand?.slug)) && cutsQ.isPending;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 p-0 md:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/organic" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Organic social</Link>
          <h1 className="text-2xl font-semibold">Final review</h1>
          <FinalReviewTabs active="unplanned" unplannedCount={isLoading ? undefined : unplanned.length} />
        </div>
        {planned.length + unplanned.length > 0 && (
          <p className="text-sm text-muted-foreground">
            <span className="font-medium tabular-nums text-foreground">{planned.length}</span> of{" "}
            <span className="tabular-nums">{planned.length + unplanned.length}</span> in Final review planned
          </p>
        )}
      </header>

      {isLoading && (
        <Card><CardContent className="p-8 text-center text-sm text-muted-foreground">Loading cuts…</CardContent></Card>
      )}

      {!isLoading && (
        <>
          <p className="text-sm text-muted-foreground">Add a cut to the plan here, then set its day on the Plan tab.</p>
          {unplanned.length === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">Every cut in Final review is planned.</p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6" role="list">
              {unplanned.map((c) => (
                <div key={c.ref} role="listitem" className={cn("flex flex-col gap-2 rounded-lg border bg-card p-2", LIFT)}>
                  <span className="block aspect-[3/4] w-full overflow-hidden rounded-md"><LazyCover cut={c} /></span>
                  <HoverTip content={c.title}><span className="line-clamp-2 break-words text-sm leading-tight">{c.title}</span></HoverTip>
                  {canEdit && (
                    <Button size="sm" variant="outline" className="h-8 cursor-pointer text-xs" onClick={() => addToPlan(c, planned)} aria-label={`Add ${c.title} to the plan`}>
                      <Plus className="mr-1 h-3 w-3" aria-hidden="true" />Add to plan
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
