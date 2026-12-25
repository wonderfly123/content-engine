"use client";

import { format } from "date-fns";
import { useQuery } from "@tanstack/react-query";
import { ProfileGrid } from "@/components/organic/profile-grid";
import { Input } from "@/components/ui/input";
import { gridAsOf, refOfPlanId, type LiveTile, type ScheduledItem } from "@/lib/instagram/grid";
import { gridQueryOptions } from "@/lib/instagram/grid-client";
import { useBrandStore } from "@/lib/stores/brand-store";
import { addDays, daysBetween, type PlanDay } from "@/lib/reels/plan-layout";

const MAX_TILES = 18;

/**
 * The profile grid as it would look at the end of a chosen day: the planned grid posts up to then (newest first) above
 * what is already scheduled and the account's real posts. A planned or scheduled tile opens that post beside the grid.
 */
export function PlanGrid({
  asOf, onAsOf, days, scheduled, planned, live, draftThumbs, liveNote, handle, selectedRef, selectedPostId, onSelect, onOpenPost,
}: {
  asOf: string;
  onAsOf: (date: string) => void;
  days: PlanDay[];
  scheduled: ScheduledItem[];
  planned: ScheduledItem[];
  live: LiveTile[];
  draftThumbs: Record<string, string>;
  liveNote: string | null;
  handle: string | null;
  selectedRef: string | null;
  /** The scheduled post open beside the grid, when one is. */
  selectedPostId: string | null;
  onSelect: (ref: string) => void;
  /** A scheduled post's tile: it opens beside the grid, like a planned one. */
  onOpenPost: (postId: string) => void;
}) {
  // The profile header comes from the same cached grid query the Plan page already runs (no extra request).
  const brand = useBrandStore((s) => s.active);
  const brandId = typeof brand?.id === "string" && /^[0-9a-f-]{36}$/i.test(brand.id) ? brand.id : undefined;
  const profile = useQuery(gridQueryOptions(brandId)).data?.profile ?? null;
  const end = new Date(`${asOf}T23:59:59`);
  const tiles = gridAsOf(scheduled, planned, live, Number.isNaN(end.getTime()) ? new Date() : end);
  const first = days[0]?.date;
  const last = days[days.length - 1]?.date;
  const label = Number.isNaN(end.getTime()) ? asOf : format(end, "MMM d");
  const openOther = (id: string) => {
    const ref = refOfPlanId(id);
    if (ref) onSelect(ref);
    else onOpenPost(id);
  };
  return (
    <section className="flex flex-col gap-2" aria-label={`Grid as of ${label}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Grid as of {label}</h2>
        <Input type="date" value={asOf} onChange={(e) => { if (e.target.value) onAsOf(e.target.value); }} className="h-8 w-auto text-xs" aria-label="Show the grid as of" />
      </div>
      {first && last && first !== last && (
        <input
          type="range"
          min={0}
          max={daysBetween(first, last)}
          value={Math.min(Math.max(daysBetween(first, asOf), 0), daysBetween(first, last))}
          onChange={(e) => onAsOf(addDays(first, Number(e.target.value)))}
          className="w-full cursor-pointer accent-orange-500 branded:accent-primary"
          aria-label="Move through the plan's days"
        />
      )}
      <ProfileGrid
        tiles={tiles}
        selectedId={selectedPostId ?? (selectedRef ? `plan-${selectedRef}` : null)}
        onSelect={openOther}
        draftThumbs={draftThumbs}
        liveNote={liveNote}
        scheduledCount={tiles.filter((t) => t.kind === "scheduled").length}
        maxTiles={MAX_TILES}
        handle={handle}
        profile={profile}
        legend="Dated tiles = planned or scheduled, not posted yet"
      />
    </section>
  );
}
