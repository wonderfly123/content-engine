"use client";

import { format } from "date-fns";
import { CutCover } from "@/components/organic/cut-cover";
import { LIFT } from "@/components/organic/plan/plan-tile";
import { CollabIcon, PLACE_MARKS, PlaceIcon, STATUS_LABELS, StatusIcon } from "@/components/organic/place-mark";
import { HoverTip } from "@/components/ui/hover-tip";
import { cn } from "@/lib/utils";
import { captionStart, localDayOf, postCaption, postCollaborators, postMark, postName, postsByDay, shortTime, statusMark } from "@/lib/calendar/post-view";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { plannedByDay } from "@/lib/calendar/plan-lists";
import { planInstant } from "@/lib/reels/plan";
import { placeMark } from "@/lib/reels/plan-layout";
import { channelColor, type CalendarPost, type PlannedCut } from "./post-tile";

/**
 * One day's posts as larger cards, by time: the cover, the name, where it goes, the time and the start of the caption.
 * Clicking a card opens the post's panel.
 */
export function DayView({ date, posts, planned = [], cutOf, draftThumbs, onOpen, onOpenPlanned }: {
  date: Date;
  posts: CalendarPost[];
  planned?: PlannedCut[];
  cutOf: (postId: string) => ReelCutView | null;
  draftThumbs: Record<string, string>;
  onOpen: (post: CalendarPost) => void;
  /** Opens a planned cut on the Plan page. Planned cuts show only when this is given. */
  onOpenPlanned?: (cut: PlannedCut) => void;
}) {
  const key = localDayOf(date);
  const day = postsByDay(posts).get(key) ?? [];
  const dayPlanned = onOpenPlanned ? plannedByDay(planned).get(key) ?? [] : [];
  if (day.length === 0 && dayPlanned.length === 0) {
    return <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">Nothing is scheduled on {format(date, "EEEE, MMMM d")}.</p>;
  }
  return (
    <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5" aria-label={`Posts on ${format(date, "EEEE, MMMM d")}`}>
      {day.map((p) => {
        const cut = cutOf(p.id);
        const mark = postMark(p, cut);
        const name = postName(p, cut);
        const caption = postCaption(p, cut);
        const status = statusMark(p.status);
        const collabs = postCollaborators(p, cut);
        return (
          <li key={p.id} className="min-w-0">
            <HoverTip content={caption} preserveLines>
              <button
                type="button"
                onClick={() => onOpen(p)}
                className={cn("flex w-full flex-col overflow-hidden rounded-lg border bg-card text-left", LIFT, status === "failed" && "border-destructive/60")}
              >
                <span className="relative block aspect-[3/4] w-full overflow-hidden bg-muted">
                  <CutCover cut={cut} fallbackThumb={draftThumbs[p.draftId]} />
                  <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1" style={{ backgroundColor: channelColor[p.channel] ?? "#9CA3AF" }} />
                  {status && <span className="absolute right-1.5 top-1.5 rounded-full bg-white p-0.5"><StatusIcon status={status} className="h-3.5 w-3.5" /></span>}
                </span>
                <span className="flex min-w-0 flex-col gap-1 p-2.5">
                  <span className="truncate text-sm font-semibold">{name}</span>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <PlaceIcon mark={mark} className="h-3.5 w-3.5" />
                    <span className="truncate">{PLACE_MARKS[mark].label}</span>
                    {collabs.length > 0 && <CollabIcon className="h-3.5 w-3.5" />}
                    <span className="ml-auto shrink-0 tabular-nums">{shortTime(p.scheduledFor)}</span>
                  </span>
                  {status && <span className={cn("text-xs", status === "failed" ? "text-destructive" : "text-muted-foreground")}>{STATUS_LABELS[status]}</span>}
                  {caption && <span className="line-clamp-2 text-xs text-muted-foreground">{captionStart(caption, 24)}</span>}
                </span>
              </button>
            </HoverTip>
          </li>
        );
      })}
      {dayPlanned.map((c) => {
        const mark = placeMark(c);
        const caption = (c.caption ?? "").trim();
        const time = shortTime(planInstant(c.plan));
        return (
          <li key={`plan-${c.ref}`} className="min-w-0">
            <HoverTip content={caption} preserveLines>
              <button
                type="button"
                onClick={() => onOpenPlanned!(c)}
                aria-label={[c.title, time, PLACE_MARKS[mark].label, "Planned, not scheduled yet"].join(". ")}
                data-planned-ref={c.ref}
                className={cn("flex w-full flex-col overflow-hidden rounded-lg border border-dashed border-muted-foreground/60 bg-card text-left", LIFT)}
              >
                <span className="relative block aspect-[3/4] w-full overflow-hidden bg-muted">
                  <CutCover cut={c} />
                </span>
                <span className="flex min-w-0 flex-col gap-1 p-2.5">
                  <span className="truncate text-sm font-semibold">{c.title}</span>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <PlaceIcon mark={mark} className="h-3.5 w-3.5" />
                    <span className="truncate">{PLACE_MARKS[mark].label}</span>
                    <span className="ml-auto shrink-0 tabular-nums">{time}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">Planned, not scheduled</span>
                  {caption && <span className="line-clamp-2 text-xs text-muted-foreground">{captionStart(caption, 24)}</span>}
                </span>
              </button>
            </HoverTip>
          </li>
        );
      })}
    </ul>
  );
}
