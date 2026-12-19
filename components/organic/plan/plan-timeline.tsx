"use client";

import { DayTimeline } from "@/components/organic/day-timeline";
import { dropPlan, laneOf, placeMark, stackIndex, type Lane, type PlanDay, type PlanProblem, type PlanWeek, type Planned } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { PlanGhost } from "./plan-ghost";
import { beginPlanDrag, endPlanDrag, useDraggedRef } from "./plan-drag";
import { PlanTile } from "./plan-tile";

/** The ref a drag carries (a planned tile or a tray cut). */
export const DRAG_TYPE = "application/x-plan-cut";

/**
 * The plan across time (see DayTimeline). A tile is dragged to another day, or to the other lane to change it between
 * a trial and a feed post.
 */
export function PlanTimeline({
  days, weeks, lanes, cuts, problemsOf, selectedRef, canEdit, onSelect, onDrop,
}: {
  days: PlanDay[];
  weeks: PlanWeek[];
  lanes: Map<string, Record<Lane, Planned<ReelCutView>[]>>;
  /** Every cut, so the one being dragged (from the strip or the timeline) can be found by its ref. */
  cuts: readonly ReelCutView[];
  problemsOf: (ref: string) => PlanProblem[];
  selectedRef: string | null;
  canEdit: boolean;
  onSelect: (ref: string) => void;
  onDrop: (ref: string, date: string, lane: Lane) => void;
}) {
  const dragged = useDraggedRef();
  // The ghost shows what the drop would save (dropPlan), at the place that time takes among the cell's posts.
  const renderGhost = (date: string, lane: Lane, items: Planned<ReelCutView>[]) => {
    const cut = dragged ? cuts.find((c) => c.ref === dragged) : undefined;
    if (!cut) return null;
    if (cut.plan && cut.plan.date === date && laneOf(cut.plan) === lane) return null; // dropping here changes nothing
    const landing = dropPlan(cut, date, lane);
    if (!landing.ok) return null;
    return { node: <PlanGhost cut={cut} time={landing.plan.time} />, index: stackIndex(items, cut.ref, landing.plan.time) };
  };
  return (
    <DayTimeline
      label="Plan timeline"
      days={days}
      weeks={weeks}
      lanes={lanes}
      keyOf={(c) => c.ref}
      drop={canEdit ? { type: DRAG_TYPE, onDrop, onDragStart: (key, e) => beginPlanDrag(e, key), onDragEnd: endPlanDrag, renderGhost } : undefined}
      renderTile={(c, drag) => (
        <PlanTile
          cut={c}
          mark={placeMark(c)}
          time={c.plan.time}
          problems={problemsOf(c.ref)}
          selected={c.ref === selectedRef}
          draggable={Boolean(drag)}
          onSelect={() => onSelect(c.ref)}
          onDragStart={drag?.onDragStart ?? (() => {})}
          onDragEnd={drag?.onDragEnd ?? (() => {})}
        />
      )}
    />
  );
}
