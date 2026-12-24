"use client";

import { DayTimeline } from "@/components/organic/day-timeline";
import type { PlanEntry } from "@/lib/reels/plan-entries";
import { dropPlan, laneOf, placeMark, stackIndex, type Lane, type PlanDay, type PlanProblem, type PlanWeek } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { PlanGhost } from "./plan-ghost";
import { beginPlanDrag, endPlanDrag, useDraggedRef } from "./plan-drag";
import { PlanTile } from "./plan-tile";
import { ScheduledTile } from "./scheduled-tile";

/** The ref a drag carries (a planned tile or a tray cut). */
export const DRAG_TYPE = "application/x-plan-cut";

/**
 * The plan across time (see DayTimeline). A tile is dragged to another day, or to the other lane to change it between
 * a trial and a feed post. Posts already scheduled are on it too, to look at and open, not to move.
 */
export function PlanTimeline({
  days, weeks, lanes, cuts, draftThumbs, problemsOf, selectedRef, selectedPostId, canEdit, onSelect, onOpenPost, onDrop,
}: {
  days: PlanDay[];
  weeks: PlanWeek[];
  lanes: Map<string, Record<Lane, PlanEntry<ReelCutView>[]>>;
  /** Every cut, so the one being dragged (from the strip or the timeline) can be found by its ref. */
  cuts: readonly ReelCutView[];
  /** Draft pictures by draft id, for scheduled posts with no cut. */
  draftThumbs: Record<string, string>;
  problemsOf: (ref: string) => PlanProblem[];
  selectedRef: string | null;
  selectedPostId: string | null;
  canEdit: boolean;
  onSelect: (ref: string) => void;
  onOpenPost: (postId: string) => void;
  onDrop: (ref: string, date: string, lane: Lane) => void;
}) {
  const dragged = useDraggedRef();
  // The ghost shows what the drop would save (dropPlan), at the place that time takes among the cell's posts.
  const renderGhost = (date: string, lane: Lane, items: PlanEntry<ReelCutView>[]) => {
    const cut = dragged ? cuts.find((c) => c.ref === dragged) : undefined;
    if (!cut) return null;
    if (cut.plan && cut.plan.date === date && laneOf(cut.plan) === lane) return null; // dropping here changes nothing
    const landing = dropPlan(cut, date, lane);
    if (!landing.ok) return null;
    return { node: <PlanGhost cut={cut} time={landing.plan.time} />, index: stackIndex(items.map((e) => ({ ref: e.ref, plan: { time: e.time } })), cut.ref, landing.plan.time) };
  };
  return (
    <DayTimeline
      label="Plan timeline"
      days={days}
      weeks={weeks}
      lanes={lanes}
      keyOf={(e) => e.ref}
      drop={canEdit ? { type: DRAG_TYPE, onDrop, onDragStart: (key, e) => beginPlanDrag(e, key), onDragEnd: endPlanDrag, renderGhost } : undefined}
      renderTile={(e, drag) => e.kind === "scheduled" ? (
        <ScheduledTile
          item={e.item}
          mark={e.mark}
          time={e.time}
          fallbackThumb={draftThumbs[e.item.post.draftId]}
          selected={e.item.post.id === selectedPostId}
          onSelect={() => onOpenPost(e.item.post.id)}
        />
      ) : (
        <PlanTile
          cut={e.cut}
          mark={placeMark(e.cut)}
          time={e.time}
          problems={problemsOf(e.ref)}
          selected={e.ref === selectedRef}
          draggable={Boolean(drag)}
          onSelect={() => onSelect(e.ref)}
          onDragStart={drag?.onDragStart ?? (() => {})}
          onDragEnd={drag?.onDragEnd ?? (() => {})}
        />
      )}
    />
  );
}
