"use client";

import { DayTimeline } from "@/components/organic/day-timeline";
import { placeMark, type Lane, type PlanDay, type PlanProblem, type PlanWeek, type Planned } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { PlanTile } from "./plan-tile";

/** The ref a drag carries (a planned tile or a tray cut). */
export const DRAG_TYPE = "application/x-plan-cut";

/**
 * The plan across time (see DayTimeline). A tile is dragged to another day, or to the other lane to change it between
 * a trial and a feed post.
 */
export function PlanTimeline({
  days, weeks, lanes, problemsOf, selectedRef, canEdit, onSelect, onDrop,
}: {
  days: PlanDay[];
  weeks: PlanWeek[];
  lanes: Map<string, Record<Lane, Planned<ReelCutView>[]>>;
  problemsOf: (ref: string) => PlanProblem[];
  selectedRef: string | null;
  canEdit: boolean;
  onSelect: (ref: string) => void;
  onDrop: (ref: string, date: string, lane: Lane) => void;
}) {
  return (
    <DayTimeline
      label="Plan timeline"
      days={days}
      weeks={weeks}
      lanes={lanes}
      keyOf={(c) => c.ref}
      drop={canEdit ? { type: DRAG_TYPE, onDrop } : undefined}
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
