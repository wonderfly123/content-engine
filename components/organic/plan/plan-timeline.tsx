"use client";

import { Fragment, useState } from "react";
import { cn } from "@/lib/utils";
import { PLAN_SEASONS, SEASON_LABELS } from "@/lib/reels/plan";
import { LANES, placeMark, type Lane, type PlanDay, type PlanProblem, type PlanWeek, type Planned, type SeasonSegment } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { PlanTile, SEASON_COLORS } from "./plan-tile";

export { SEASON_COLORS };

const LANE_LABELS: Record<Lane, { name: string; help: string }> = {
  feed: { name: "Feed", help: "Grid, Reels tab, carousels: what followers see" },
  trial: { name: "Trial", help: "Trial Reels: non-followers only" },
};

const WEEKDAY = ["S", "M", "T", "W", "T", "F", "S"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayNumber = (date: string) => Number(date.slice(8, 10));
const monthOf = (date: string) => MONTH[Number(date.slice(5, 7)) - 1] ?? "";
/** The ref a drag carries (a planned tile or a tray cut). */
export const DRAG_TYPE = "application/x-plan-cut";

/**
 * The plan across time: a season legend, then one column per day with two lanes, Feed and Trial, and the weeks below.
 * Several posts on one day in one lane stack. A tile is dragged to another day, or to the other lane to change it
 * between a trial and a feed post.
 */
export function PlanTimeline({
  days, weeks, lanes, problemsOf, selectedRef, canEdit, onSelect, onDrop,
}: {
  days: PlanDay[];
  /** Ignored. TODO: plan-view can stop passing it. */
  segments?: SeasonSegment[];
  weeks: PlanWeek[];
  lanes: Map<string, Record<Lane, Planned<ReelCutView>[]>>;
  problemsOf: (ref: string) => PlanProblem[];
  selectedRef: string | null;
  canEdit: boolean;
  onSelect: (ref: string) => void;
  onDrop: (ref: string, date: string, lane: Lane) => void;
}) {
  const [over, setOver] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const columns = `4.75rem repeat(${days.length}, 4rem)`;
  const col = (i: number) => i + 2;
  const sticky = "sticky left-0 z-20 bg-background";

  return (
    <div className="overflow-x-auto rounded-lg border bg-card pb-2" role="region" aria-label="Plan timeline">
      <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 text-[10px] text-muted-foreground" aria-label="Post tags">
        {PLAN_SEASONS.map((k) => (
          <li key={k} className="flex items-center gap-1"><span className={cn("h-2 w-2 rounded-full", SEASON_COLORS[k])} aria-hidden="true" />{SEASON_LABELS[k]}</li>
        ))}
      </ul>
      <div className="grid w-max gap-y-1" style={{ gridTemplateColumns: columns }}>
        {/* Day headers */}
        <div className={cn(sticky, "row-start-1")} style={{ gridColumn: 1 }} />
        {days.map((d, i) => (
          <div key={`head-${d.date}`} className={cn("row-start-1 flex flex-col items-center py-1 text-[10px] leading-tight", d.weekend && "bg-muted/50", d.today && "bg-orange-100 font-semibold text-orange-700 dark:bg-orange-950 dark:text-orange-300")} style={{ gridColumn: col(i) }}>
            <span className="text-muted-foreground">{i === 0 || dayNumber(d.date) === 1 ? monthOf(d.date) : WEEKDAY[d.weekday]}</span>
            <span className="text-xs font-medium tabular-nums">{dayNumber(d.date)}</span>
          </div>
        ))}

        {/* Lanes */}
        {LANES.map((lane, row) => (
          <Fragment key={lane}>
            <div className={cn(sticky, "flex flex-col justify-center px-2")} style={{ gridColumn: 1, gridRow: row + 2 }} title={LANE_LABELS[lane].help}>
              <span className="text-xs font-semibold">{LANE_LABELS[lane].name}</span>
              <span className="text-[10px] leading-tight text-muted-foreground">{lane === "feed" ? "Followers" : "Non-followers"}</span>
            </div>
            {days.map((d, i) => {
              const id = `${d.date}:${lane}`;
              const posts = lanes.get(d.date)?.[lane] ?? [];
              return (
                <div
                  key={id}
                  style={{ gridColumn: col(i), gridRow: row + 2 }}
                  className={cn(
                    "flex min-h-24 flex-col gap-1 border-l border-border/50 px-1 py-1",
                    d.weekend && "bg-muted/50",
                    d.today && "bg-orange-50 dark:bg-orange-950/40",
                    dragging && "transition-colors motion-reduce:transition-none",
                    over === id && "bg-orange-100 ring-2 ring-inset ring-orange-400 dark:bg-orange-900/50",
                  )}
                  onDragOver={(e) => { if (!canEdit || !e.dataTransfer.types.includes(DRAG_TYPE)) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (over !== id) setOver(id); }}
                  onDragLeave={() => setOver((o) => (o === id ? null : o))}
                  onDrop={(e) => {
                    e.preventDefault();
                    setOver(null);
                    setDragging(false);
                    const ref = e.dataTransfer.getData(DRAG_TYPE);
                    if (ref) onDrop(ref, d.date, lane);
                  }}
                >
                  {posts.map((c) => (
                    <PlanTile
                      key={c.ref}
                      cut={c}
                      mark={placeMark(c)}
                      time={c.plan.time}
                      season={c.plan.season}
                      problems={problemsOf(c.ref)}
                      selected={c.ref === selectedRef}
                      draggable={canEdit}
                      onSelect={() => onSelect(c.ref)}
                      onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, c.ref); e.dataTransfer.effectAllowed = "move"; setDragging(true); }}
                      onDragEnd={() => { setDragging(false); setOver(null); }}
                    />
                  ))}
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
