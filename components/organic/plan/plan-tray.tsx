"use client";

import { useMemo, useState } from "react";
import { Check, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/hover-tip";
import { cn } from "@/lib/utils";
import type { Planned } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { DRAG_TYPE } from "./plan-timeline";
import { beginPlanDrag, endPlanDrag, useDraggedRef } from "./plan-drag";
import { PlanGhost } from "./plan-ghost";
import { PlanThese } from "./plan-these";
import { LazyCover, LIFT } from "./plan-tile";

/**
 * Final review cuts with no plan yet, as a strip above the timeline: drag one onto a day (it takes that day's default
 * time and place), Add puts it on the next free feed day, or tick several and plan them together (Plan all when none is
 * ticked). A click on a cut opens it. A planned tile dropped here comes back off the plan; with nothing waiting, a slim row stays to take that drop.
 */
export function PlanTray({ cuts, planned, canEdit, onOpen, onAdd, onRemove }: { cuts: ReelCutView[]; planned: Planned[]; canEdit: boolean; onOpen: (ref: string) => void; onAdd: (cut: ReelCutView) => void; onRemove: (ref: string) => void }) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState(false);
  const dragged = useDraggedRef();
  const [over, setOver] = useState(false);
  // A planned post being dragged: the strip (or, with nothing waiting, a slim row) takes it back off the plan.
  const draggedPlanned = canEdit && dragged ? planned.find((c) => c.ref === dragged) : undefined;
  // Only cuts still unplanned stay ticked (a cut planned elsewhere drops out).
  const chosen = useMemo(() => cuts.filter((c) => picked.has(c.ref)), [cuts, picked]);
  const toggle = (ref: string) => setPicked((p) => { const n = new Set(p); if (n.has(ref)) n.delete(ref); else n.add(ref); return n; });
  if (cuts.length === 0 && !(canEdit && planned.length > 0)) return null;
  const forDialog = chosen.length > 0 ? chosen : cuts;

  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (!draggedPlanned || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (!over) setOver(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
      setOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!draggedPlanned) return;
      e.preventDefault();
      const ref = e.dataTransfer.getData(DRAG_TYPE) || draggedPlanned.ref;
      setOver(false);
      endPlanDrag();
      if (planned.some((c) => c.ref === ref)) onRemove(ref);
    },
  };
  const dropLabel = "Drop to take it off the plan";

  // Nothing waiting: a slim row stays in place (so the page does not shift when a drag starts) and takes a planned post.
  if (cuts.length === 0) {
    return (
      <section
        aria-label="Not planned yet"
        {...dropProps}
        className={cn("flex h-10 items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground transition-colors motion-reduce:transition-none", draggedPlanned && "border-orange-500 text-orange-700 dark:text-orange-300 branded:border-primary branded:text-brand-ink", over && "bg-orange-100/70 dark:bg-orange-900/40 branded:bg-brand-tint")}
      >
        {draggedPlanned ? dropLabel : "Nothing waiting. Drag a planned post here to take it off the plan."}
      </section>
    );
  }

  return (
    <section
      className={cn("flex flex-col gap-1 rounded-lg transition-colors motion-reduce:transition-none", draggedPlanned && "outline-dashed outline-2 outline-offset-4 outline-orange-500 bg-orange-50/60 dark:bg-orange-950/30 branded:outline-primary branded:bg-brand-tint/60", over && "bg-orange-100/70 dark:bg-orange-900/40 branded:bg-brand-tint")}
      aria-label="Not planned yet"
      {...dropProps}
    >
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Not planned yet <span className="font-normal text-muted-foreground">({cuts.length})</span></h2>
        {draggedPlanned && <span className="text-xs font-medium text-orange-700 dark:text-orange-300 branded:text-brand-ink">{dropLabel}</span>}
        {canEdit && !draggedPlanned && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className="cursor-pointer" onClick={() => setPicked(new Set(cuts.map((c) => c.ref)))}>Select all</Button>
            <Button size="sm" variant="outline" className="cursor-pointer" onClick={() => setPicked(new Set())} disabled={chosen.length === 0}>Clear</Button>
            <Button size="sm" className="cursor-pointer bg-orange-500 text-white hover:bg-orange-600 branded:bg-primary branded:text-primary-foreground branded:hover:bg-primary/90" onClick={() => setDialog(true)}>
              {chosen.length === 0 ? `Plan all ${cuts.length}` : `Plan ${chosen.length} selected`}
            </Button>
          </div>
        )}
      </div>
      {/* Padding all round so the lift and glow of a tile are not cut off by the scroller. */}
      <div className="-mx-2 flex gap-2.5 overflow-x-auto px-2 py-3" role="list">
        {draggedPlanned && over && <div className="w-28 shrink-0 p-1.5" aria-hidden="true"><PlanGhost cut={null} /></div>}
        {cuts.map((c) => {
          const on = picked.has(c.ref);
          return (
            <HoverTip key={c.ref} content={canEdit ? `${c.title}. Click to open, or drag onto a day.` : `${c.title}. Click to open.`}>
              <div
                role="listitem"
                draggable={canEdit}
                onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, c.ref); e.dataTransfer.effectAllowed = "move"; beginPlanDrag(e, c.ref); }}
                onDragEnd={endPlanDrag}
                className={cn("flex w-28 shrink-0 flex-col gap-1.5 rounded-lg border bg-card p-1.5", dragged === c.ref && "opacity-40", canEdit && "cursor-grab active:cursor-grabbing", LIFT)}
              >
                {/* The tick box sits beside the open button, not in it: a button cannot hold another. */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => onOpen(c.ref)}
                    aria-label={`Open ${c.title}`}
                    className="flex w-full cursor-pointer flex-col gap-1.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 branded:focus-visible:ring-primary"
                  >
                    <span className="block aspect-[3/4] w-full overflow-hidden rounded-md"><LazyCover cut={c} /></span>
                    <span className="block w-full truncate px-0.5 text-xs leading-tight">{c.title}</span>
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      aria-pressed={on}
                      aria-label={`Select ${c.title}`}
                      onClick={() => toggle(c.ref)}
                      className={cn("absolute left-1.5 top-1.5 flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border-2 border-white shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 branded:focus-visible:ring-primary", on ? "bg-orange-500 text-white branded:bg-primary branded:text-primary-foreground" : "bg-black/40")}
                    >
                      {on && <Check className="h-4 w-4" aria-hidden="true" />}
                    </button>
                  )}
                </div>
                {canEdit && (
                  <Button size="sm" variant="outline" className="h-7 w-full cursor-pointer gap-1 px-2 text-xs" onClick={() => onAdd(c)} aria-label={`Add ${c.title} to the plan`}>
                    <Plus className="h-3 w-3 shrink-0" aria-hidden="true" />Add
                  </Button>
                )}
              </div>
            </HoverTip>
          );
        })}
      </div>
      <PlanThese cuts={forDialog} planned={planned} open={dialog} onOpenChange={setDialog} onDone={() => setPicked(new Set())} />
    </section>
  );
}
