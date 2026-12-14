"use client";

import { addDays, endOfMonth, endOfWeek, format, isSameDay, isSameMonth, startOfMonth, startOfWeek } from "date-fns";
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { isOptimalSlot, type OptimalSlot } from "@/lib/calendar/optimal-times";
import { postsByDay, type PostCut } from "@/lib/calendar/post-view";
import { OptimalTimeBadge } from "./optimal-time-badge";
import { PostTile, type CalendarPost } from "./post-tile";

interface MonthViewProps {
  date: Date;
  posts: CalendarPost[];
  cutOf: (postId: string) => PostCut | null;
  optimalSlots?: OptimalSlot[];
  onOpen: (post: CalendarPost) => void;
  /** The day number was clicked: show that day. */
  onDay: (day: Date) => void;
}

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SHOWN = 4;

export function MonthView({ date, posts, cutOf, optimalSlots = [], onOpen, onDay }: MonthViewProps) {
  const days = useMemo(() => {
    const start = startOfWeek(startOfMonth(date), { weekStartsOn: 0 });
    const end = endOfWeek(endOfMonth(date), { weekStartsOn: 0 });
    const arr: Date[] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) arr.push(d);
    return arr;
  }, [date]);

  const byDay = useMemo(() => postsByDay(posts), [posts]);

  return (
    <div className="rounded-lg border bg-card">
      <div className="grid grid-cols-7 border-b text-xs font-medium text-muted-foreground">
        {WEEKDAY_LABELS.map((d) => (
          <div key={d} className="px-2 py-1.5">{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((d) => {
          const key = format(d, "yyyy-MM-dd");
          const dayPosts = byDay.get(key) ?? [];
          const visible = dayPosts.slice(0, SHOWN);
          const overflow = dayPosts.length - visible.length;
          const inMonth = isSameMonth(d, date);
          const isToday = isSameDay(d, new Date());
          const hasOptimal = optimalSlots.length > 0 && isOptimalSlot(d, optimalSlots);
          return (
            <div
              key={key}
              className={cn("flex min-h-[96px] min-w-0 flex-col gap-1 border-b border-r px-1 py-1", !inMonth && "bg-muted/40 text-muted-foreground")}
            >
              <div className="flex items-center justify-between text-[11px]">
                <button
                  type="button"
                  onClick={() => onDay(d)}
                  aria-label={`Show ${format(d, "EEEE, MMMM d")}`}
                  className={cn(
                    "inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 tabular-nums hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    isToday && "bg-primary text-primary-foreground hover:bg-primary/90",
                  )}
                >
                  {format(d, "d")}
                </button>
                {hasOptimal && <OptimalTimeBadge />}
              </div>
              <div className="flex min-w-0 flex-col gap-0.5">
                {visible.map((p) => (
                  <PostTile key={p.id} post={p} cut={cutOf(p.id)} onOpen={onOpen} compact />
                ))}
                {overflow > 0 && (
                  <button type="button" onClick={() => onDay(d)} className="self-start rounded px-1 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground">
                    +{overflow} more
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
