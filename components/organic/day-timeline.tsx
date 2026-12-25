"use client";

import { Fragment, useState } from "react";
import { cn } from "@/lib/utils";
import { HoverTip } from "@/components/ui/hover-tip";
import { LANES, type Lane, type PlanDay, type PlanWeek } from "@/lib/reels/plan-layout";

const LANE_LABELS: Record<Lane, { name: string; sub: string; help: string }> = {
  feed: { name: "Feed", sub: "Followers", help: "Grid, Reels tab, carousels: what followers see" },
  trial: { name: "Trial", sub: "Non-followers", help: "Trial Reels: non-followers only" },
};

const WEEKDAY = ["S", "M", "T", "W", "T", "F", "S"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayNumber = (date: string) => Number(date.slice(8, 10));
const monthOf = (date: string) => MONTH[Number(date.slice(5, 7)) - 1] ?? "";

/** What a tile gets to be dragged: set on the tile only when the timeline takes drops. */
export interface TileDrag {
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}

/**
 * Posts across time, as the Plan page shows them: one column per day with two lanes, Feed and Trial, and the weeks
 * below. Several posts on one day in one lane stack. With `drop`, a tile can be dragged to another day or lane.
 */
export function DayTimeline<T>({
  days, weeks, lanes, keyOf, renderTile, drop, label = "Timeline",
}: {
  days: PlanDay[];
  weeks: PlanWeek[];
  lanes: ReadonlyMap<string, Record<Lane, T[]>>;
  keyOf: (item: T) => string;
  renderTile: (item: T, drag: TileDrag | null) => React.ReactNode;
  /** The drag's data type and what a drop does; left out, the timeline is read-only. */
  drop?: {
    type: string;
    onDrop: (key: string, date: string, lane: Lane) => void;
    /** Extra work when a tile starts to be dragged (for example a smaller drag image). */
    onDragStart?: (key: string, e: React.DragEvent) => void;
    /** Called when a drag ends or lands. */
    onDragEnd?: () => void;
    /** A preview of the dropped post in the cell it would land in: the node and its place among `items` (null: none). */
    renderGhost?: (date: string, lane: Lane, items: T[]) => { node: React.ReactNode; index: number } | null;
  };
  label?: string;
}) {
  const [over, setOver] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const columns = `4.75rem repeat(${days.length}, 4rem)`;
  const col = (i: number) => i + 2;
  const sticky = "sticky left-0 z-20 bg-background";
  const dragOf = (item: T): TileDrag | null => drop
    ? {
      onDragStart: (e) => { e.dataTransfer.setData(drop.type, keyOf(item)); e.dataTransfer.effectAllowed = "move"; drop.onDragStart?.(keyOf(item), e); setDragging(true); },
      onDragEnd: () => { setDragging(false); setOver(null); drop.onDragEnd?.(); },
    }
    : null;

  return (
    <div className="overflow-x-auto rounded-lg border bg-card pb-2" role="region" aria-label={label}>
      <div className="grid w-max gap-y-1" style={{ gridTemplateColumns: columns }}>
        {/* Day headers */}
        <div className={cn(sticky, "row-start-1")} style={{ gridColumn: 1 }} />
        {days.map((d, i) => (
          <div key={`head-${d.date}`} className={cn("row-start-1 flex flex-col items-center py-1 text-[10px] leading-tight", d.weekend && "bg-muted/50", d.today && "bg-orange-100 font-semibold text-orange-700 dark:bg-orange-950 dark:text-orange-300 branded:bg-brand-tint branded:text-brand-ink")} style={{ gridColumn: col(i) }}>
            <span className="text-muted-foreground">{i === 0 || dayNumber(d.date) === 1 ? monthOf(d.date) : WEEKDAY[d.weekday]}</span>
            <span className="text-xs font-medium tabular-nums">{dayNumber(d.date)}</span>
          </div>
        ))}

        {/* Lanes */}
        {LANES.map((lane, row) => (
          <Fragment key={lane}>
            <HoverTip content={LANE_LABELS[lane].help} side="right"><div className={cn(sticky, "flex flex-col justify-center px-2")} style={{ gridColumn: 1, gridRow: row + 2 }}>
              <span className="text-xs font-semibold">{LANE_LABELS[lane].name}</span>
              <span className="text-[10px] leading-tight text-muted-foreground">{LANE_LABELS[lane].sub}</span>
            </div></HoverTip>
            {days.map((d, i) => {
              const id = `${d.date}:${lane}`;
              const items = lanes.get(d.date)?.[lane] ?? [];
              const ghost = over === id ? drop?.renderGhost?.(d.date, lane, items) ?? null : null;
              const children = items.map((item) => <Fragment key={keyOf(item)}>{renderTile(item, dragOf(item))}</Fragment>);
              if (ghost) children.splice(ghost.index, 0, <div key="ghost" className="pointer-events-none">{ghost.node}</div>);
              return (
                <div
                  key={id}
                  style={{ gridColumn: col(i), gridRow: row + 2 }}
                  className={cn(
                    "flex min-h-24 flex-col gap-1 border-l border-border/50 px-1 py-1",
                    d.weekend && "bg-muted/50",
                    d.today && "bg-orange-50 dark:bg-orange-950/40 branded:bg-brand-tint/50",
                    dragging && "transition-colors motion-reduce:transition-none",
                    over === id && "bg-orange-100/70 dark:bg-orange-900/40 branded:bg-brand-tint",
                  )}
                  onDragOver={drop ? (e) => { if (!e.dataTransfer.types.includes(drop.type)) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (over !== id) setOver(id); } : undefined}
                  onDragLeave={drop ? (e) => { if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return; setOver((o) => (o === id ? null : o)); } : undefined}
                  onDrop={drop ? (e) => {
                    e.preventDefault();
                    setOver(null);
                    setDragging(false);
                    drop.onDragEnd?.();
                    const key = e.dataTransfer.getData(drop.type);
                    if (key) drop.onDrop(key, d.date, lane);
                  } : undefined}
                >
                  {children}
                </div>
              );
            })}
          </Fragment>
        ))}

        {/* Weeks */}
        <div className={cn(sticky, "row-start-4 px-2 text-[10px] text-muted-foreground")} style={{ gridColumn: 1 }}>Week</div>
        {weeks.map((w) => (
          <div key={`week-${w.date}`} className="row-start-4 border-l border-border px-1.5 pt-1 text-[10px] leading-tight text-muted-foreground" style={{ gridColumn: `${col(w.start)} / span ${w.span}` }}>
            <span className="block truncate font-medium text-foreground">{monthOf(w.date)} {dayNumber(w.date)}</span>
            <span className="block truncate tabular-nums">{w.feed} feed · {w.trial} trial</span>
          </div>
        ))}
      </div>
    </div>
  );
}
