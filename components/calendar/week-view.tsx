"use client";

import { addDays, format, isSameDay, startOfWeek } from "date-fns";
import { useMemo, useState } from "react";
import { isOptimalSlot, type OptimalSlot } from "@/lib/calendar/optimal-times";
import type { PostCut } from "@/lib/calendar/post-view";
import { OptimalTimeBadge } from "./optimal-time-badge";
import { planInstant } from "@/lib/reels/plan";
import { PlannedTile, PostTile, type CalendarPost, type PlannedCut } from "./post-tile";
import { cn } from "@/lib/utils";

interface WeekViewProps {
  date: Date;
  posts: CalendarPost[];
  /** Cuts planned for a time but not scheduled yet: dashed tiles that open on the Plan page. */
  planned?: PlannedCut[];
  cutOf: (postId: string) => PostCut | null;
  optimalSlots?: OptimalSlot[];
  onOpen: (post: CalendarPost) => void;
  onOpenPlanned?: (cut: PlannedCut) => void;
  /** A day's heading was clicked: show that day. */
  onDay: (day: Date) => void;
  onReschedule?: (postId: string, newScheduledFor: Date) => void;
}

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => i);

export function WeekView({ date, posts, planned = [], cutOf, optimalSlots = [], onOpen, onOpenPlanned, onDay, onReschedule }: WeekViewProps) {
  const weekStart = useMemo(() => startOfWeek(date, { weekStartsOn: 0 }), [date]);
  const days = useMemo(() => WEEKDAYS.map((i) => addDays(weekStart, i)), [weekStart]);
  const [dragOver, setDragOver] = useState<string | null>(null);

  // Index posts by (dayKey:hour), by time within the hour.
  const byCell = useMemo(() => {
    const m = new Map<string, CalendarPost[]>();
    [...posts].sort((a, b) => Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor)).forEach((p) => {
      const d = new Date(p.scheduledFor);
      const key = `${format(d, "yyyy-MM-dd")}:${d.getHours()}`;
      const arr = m.get(key) ?? [];
      arr.push(p);
      m.set(key, arr);
    });
    return m;
  }, [posts]);

  const plannedByCell = useMemo(() => {
    const m = new Map<string, PlannedCut[]>();
    if (!onOpenPlanned) return m;
    for (const c of planned) {
      const key = `${c.plan.date}:${planInstant(c.plan).getHours()}`;
      m.set(key, [...(m.get(key) ?? []), c]);
    }
    return m;
  }, [planned, onOpenPlanned]);

  function handleDragStart(e: React.DragEvent, postId: string) {
    e.dataTransfer.setData("text/post-id", postId);
    e.dataTransfer.effectAllowed = "move";
  }

  function handleDrop(e: React.DragEvent, day: Date, hour: number) {
    e.preventDefault();
    const postId = e.dataTransfer.getData("text/post-id");
    setDragOver(null);
    if (!postId || !onReschedule) return;
    const target = new Date(day);
    target.setHours(hour, 0, 0, 0);
    onReschedule(postId, target);
  }

  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <div className="grid min-w-[800px] grid-cols-[60px_repeat(7,minmax(0,1fr))]">
        <div className="border-b border-r bg-muted/40" />
        {days.map((d) => {
          const isToday = isSameDay(d, new Date());
          return (
            <button
              key={d.toISOString()}
              type="button"
              onClick={() => onDay(d)}
              aria-label={`Show ${format(d, "EEEE, MMMM d")}`}
              className={cn("border-b border-r px-2 py-1.5 text-left text-xs font-medium hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", isToday && "bg-primary/5")}
            >
              <div>{format(d, "EEE")}</div>
              <div className={cn("text-muted-foreground", isToday && "font-semibold text-primary")}>{format(d, "MMM d")}</div>
            </button>
          );
        })}

        {HOURS.map((hour) => (
          <div key={`row-${hour}`} className="contents">
            <div className="border-b border-r px-1.5 py-1 text-[10px] text-muted-foreground tabular-nums">
              {hour.toString().padStart(2, "0")}:00
            </div>
            {days.map((day) => {
              const key = `${format(day, "yyyy-MM-dd")}:${hour}`;
              const cellPosts = byCell.get(key) ?? [];
              const slotDate = new Date(day);
              slotDate.setHours(hour, 0, 0, 0);
              const isOptimal = optimalSlots.length > 0 && isOptimalSlot(slotDate, optimalSlots);
              return (
                <div
                  key={key}
                  className={cn("relative min-h-[36px] min-w-0 border-b border-r px-0.5 py-0.5", dragOver === key && "bg-accent/60")}
                  onDragOver={onReschedule ? (e) => { e.preventDefault(); setDragOver(key); } : undefined}
                  onDragLeave={() => setDragOver((k) => (k === key ? null : k))}
                  onDrop={(e) => handleDrop(e, day, hour)}
                >
                  {isOptimal && (
                    <div className="absolute right-1 top-0.5">
                      <OptimalTimeBadge />
                    </div>
                  )}
                  <div className="flex flex-col gap-0.5">
                    {cellPosts.map((p) => (
                      <PostTile
                        key={p.id}
                        post={p}
                        cut={cutOf(p.id)}
                        onOpen={onOpen}
                        compact
                        draggable={p.status === "queued" && Boolean(onReschedule)}
                        onDragStart={handleDragStart}
                      />
                    ))}
                    {(plannedByCell.get(key) ?? []).map((c) => (
                      <PlannedTile key={`plan-${c.ref}`} cut={c} onOpen={onOpenPlanned!} compact />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
