"use client";

import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { DRAG_TYPE } from "./plan-timeline";
import { LazyCover, LIFT } from "./plan-tile";

/** Final review cuts with no plan yet: drag one onto a day, or Add to plan puts it on the next free feed day. */
export function PlanTray({ cuts, canEdit, onAdd }: { cuts: ReelCutView[]; canEdit: boolean; onAdd: (cut: ReelCutView) => void }) {
  return (
    <section className="flex flex-col gap-2" aria-label="Not planned yet">
      <h2 className="text-sm font-medium">Not planned yet <span className="font-normal text-muted-foreground">({cuts.length} in Final review)</span></h2>
      {cuts.length === 0 ? (
        <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">Every cut in Final review is planned.</p>
      ) : (
        <div className="flex gap-2 overflow-x-auto pb-1" role="list">
          {cuts.map((c) => (
            <div
              key={c.ref}
              role="listitem"
              draggable={canEdit}
              onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, c.ref); e.dataTransfer.effectAllowed = "move"; }}
              className={cn("flex w-24 shrink-0 flex-col gap-1 rounded-lg border bg-card p-1.5", canEdit && "cursor-grab active:cursor-grabbing", LIFT)}
              title={canEdit ? `${c.title}. Drag onto a day.` : c.title}
            >
              <span className="block aspect-[3/4] w-full overflow-hidden rounded-md"><LazyCover cut={c} /></span>
              <span className="line-clamp-2 break-words text-[11px] leading-tight">{c.title}</span>
              {canEdit && (
                <Button size="sm" variant="outline" className="h-7 cursor-pointer px-1 text-[11px]" onClick={() => onAdd(c)} aria-label={`Add ${c.title} to the plan`}>
                  <Plus className="mr-0.5 h-3 w-3" aria-hidden="true" />Add to plan
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
