"use client";

import { Fragment, useState } from "react";
import { cn } from "@/lib/utils";
import { SEASON_LABELS, type PlanSeason } from "@/lib/reels/plan";
import { LANES, placeMark, type Lane, type PlanDay, type PlanProblem, type PlanWeek, type Planned, type SeasonSegment } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { PlanTile } from "./plan-tile";

export const SEASON_COLORS: Record<PlanSeason, string> = {
  xmas: "bg-red-500",
  fall: "bg-orange-500",
  winter: "bg-sky-500",
  ever: "bg-emerald-500",
};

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
 * The plan across time: a season band, then one column per day with two lanes, Feed and Trial, and the weeks below.
 * Several posts on one day in one lane stack. A tile is dragged to another day, or to the other lane to change it
 * between a trial and a feed post.
 */
export function PlanTimeline({
  days, segments, weeks, lanes, problemsOf, selectedRef, canEdit, onSelect, onDrop,
}: {
  days: PlanDay[];
  segments: SeasonSegment[];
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
      <div className="grid w-max gap-y-1" style={{ gridTemplateColumns: columns }}>
        {/* Season band */}
        <div className={cn(sticky, "row-start-1 px-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground")} style={{ gridColumn: 1 }}>Season</div>
        {segments.map((s) => (
          <div key={`season-${s.start}`} className="row-start-1 px-0.5 pt-1" style={{ gridColumn: `${col(s.start)} / span ${s.span}` }}>
            <div className={cn("truncate rounded-sm px-1.5 py-0.5 text-[10px] font-medium text-white", SEASON_COLORS[s.season])} title={SEASON_LABELS[s.season]}>{SEASON_LABELS[s.season]}</div>
          </div>
        ))}

        {/* Day headers */}
        <div className={cn(sticky, "row-start-2")} style={{ gridColumn: 1 }} />
        {days.map((d, i) => (
          <div key={`head-${d.date}`} className={cn("row-start-2 flex flex-col items-center py-1 text-[10px] leading-tight", d.weekend && "bg-muted/50", d.today && "bg-orange-100 font-semibold text-orange-700 dark:bg-orange-950 dark:text-orange-300")} style={{ gridColumn: col(i) }}>
            <span className="text-muted-foreground">{i === 0 || dayNumber(d.date) === 1 ? monthOf(d.date) : WEEKDAY[d.weekday]}</span>
            <span className="text-xs font-medium tabular-nums">{dayNumber(d.date)}</span>
          </div>
        ))}

        {/* Lanes */}
        {LANES.map((lane, row) => (
          <Fragment key={lane}>
            <div className={cn(sticky, "flex flex-col justify-center px-2")} style={{ gridColumn: 1, gridRow: row + 3 }} title={LANE_LABELS[lane].help}>
              <span className="text-xs font-semibold">{LANE_LABELS[lane].name}</span>
              <span className="text-[10px] leading-tight text-muted-foreground">{lane === "feed" ? "Followers" : "Non-followers"}</span>
            </div>
            {days.map((d, i) => {
              const id = `${d.date}:${lane}`;
              const posts = lanes.get(d.date)?.[lane] ?? [];
              return (
                <div
                  key={id}
                  style={{ gridColumn: col(i), gridRow: row + 3 }}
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
        <div className={cn(sticky, "row-start-5 px-2 text-[10px] text-muted-foreground")} style={{ gridColumn: 1 }}>Week</div>
        {weeks.map((w) => (
          <div key={`week-${w.date}`} className="row-start-5 border-l border-border px-1.5 pt-1 text-[10px] leading-tight text-muted-foreground" style={{ gridColumn: `${col(w.start)} / span ${w.span}` }}>
            <span className="block truncate font-medium text-foreground">{monthOf(w.date)} {dayNumber(w.date)}</span>
            <span className="block truncate tabular-nums">{w.feed} feed · {w.trial} trial</span>
          </div>
        ))}
      </div>
    </div>
  );
}
