"use client";

import { AlertTriangle } from "lucide-react";
import { CutCover } from "@/components/organic/cut-cover";
import { CollabIcon, PLACE_MARKS, STATUS_LABELS, StatusIcon } from "@/components/organic/place-mark";
import { cn } from "@/lib/utils";
import { HoverTip } from "@/components/ui/hover-tip";
import type { StatusMark } from "@/lib/calendar/post-view";
import { hasBlocker, type PlaceMark, type PlanProblem } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { useDraggedRef } from "./plan-drag";

export { markLabel } from "@/components/organic/place-mark";

/** The hover language of the cut cards: a small lift and an orange glow; none when motion is reduced. */
export const LIFT =
  "transition-[transform,box-shadow] duration-200 ease-out hover:-translate-y-1 hover:shadow-[0_0_0_2px_rgb(251_146_60),0_10px_28px_-6px_rgb(249_115_22_/_0.55)] focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_rgb(251_146_60)] motion-reduce:transition-none motion-reduce:hover:translate-y-0";

/** A cut's cover, loaded once it is near the screen (see CutCover). */
export function LazyCover({ cut }: { cut: ReelCutView }) {
  return <CutCover cut={cut} />;
}

/**
 * One post on a day-by-day timeline (the Plan page and the Scheduled page): its cover, its time and where it goes,
 * a mark when something is wrong or it failed. The hover card names it and shows the start of its caption.
 */
export function TimelineTile({
  cover, name, mark, time, caption, collabs = 0, status = null, chip, problems = [], selected, draggable = false, dimmed = false, onSelect, onDragStart, onDragEnd,
}: {
  cover: React.ReactNode;
  name: string;
  mark: PlaceMark;
  time: string;
  caption?: string;
  collabs?: number;
  status?: StatusMark | null;
  /** A short word on the tile ("Scheduled"), to tell it from the others. */
  chip?: string;
  problems?: PlanProblem[];
  selected: boolean;
  draggable?: boolean;
  /** Being dragged: drawn faint while its ghost shows where it will land. */
  dimmed?: boolean;
  onSelect: () => void;
  onDragStart?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
}) {
  const { icon: Icon, label } = PLACE_MARKS[mark];
  const blocked = hasBlocker(problems);
  const said = [name, chip, time, label, status ? STATUS_LABELS[status] : null, ...problems.map((p) => p.text)].filter(Boolean).join(". ");
  return (
    <HoverTip
      className="max-w-60"
      content={
        <>
          <div className="text-[13px] font-semibold leading-snug">{name}</div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] opacity-80">
            <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="tabular-nums">{time}</span>
            <span aria-hidden="true">·</span>
            <span>{label}</span>
            {collabs > 0 && <><span aria-hidden="true">·</span><CollabIcon /><span>{collabs}</span></>}
          </div>
          {(chip || status) && <div className="mt-1 text-[11px] font-medium">{[chip, status ? STATUS_LABELS[status] : null].filter(Boolean).join(" · ")}</div>}
          {caption && <p className="mt-1.5 line-clamp-4 whitespace-pre-line border-t border-background/20 pt-1.5 text-[11px] opacity-90">{caption}</p>}
          {problems.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 border-t border-background/20 pt-1.5 text-[11px]">
              {problems.map((p) => (
                <li key={p.code} className="flex items-center gap-1.5">
                  <AlertTriangle className={cn("h-3 w-3 shrink-0", p.blocker ? "text-red-500" : "text-amber-500")} aria-hidden="true" />
                  {p.text}
                </li>
              ))}
            </ul>
          )}
        </>
      }
    >
      <button
        type="button"
        draggable={draggable}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={said}
        className={cn(
          "relative block aspect-[3/4] w-full cursor-pointer overflow-hidden rounded-md bg-muted",
          LIFT,
          draggable && "active:cursor-grabbing",
          dimmed && "opacity-40",
          selected && "shadow-[0_0_0_2px_rgb(249_115_22)]",
          status === "failed" && "ring-2 ring-inset ring-destructive",
        )}
      >
        {cover}
        {chip && (
          <span className="absolute bottom-3.5 left-0.5 rounded-full bg-white/90 px-1 py-0.5 text-[8px] font-semibold leading-none text-black shadow-sm" aria-hidden="true">
            {chip}
          </span>
        )}
        <span className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/70 to-transparent px-1 pb-0.5 pt-2 text-[9px] font-medium leading-none text-white">
          <span className="tabular-nums">{time}</span>
          <span className="flex items-center gap-0.5">
            {collabs > 0 && <CollabIcon className="h-2.5 w-2.5" />}
            <Icon className="h-3 w-3" aria-hidden="true" />
          </span>
        </span>
        {problems.length > 0 && (
          <span className={cn("absolute right-0.5 top-0.5 rounded-full p-0.5", blocked ? "bg-destructive text-white" : "bg-amber-400 text-black")} aria-hidden="true">
            <AlertTriangle className="h-2.5 w-2.5" />
          </span>
        )}
        {status && problems.length === 0 && (
          <span className="absolute right-0.5 top-0.5 rounded-full bg-white p-0.5" aria-hidden="true">
            <StatusIcon status={status} className="h-2.5 w-2.5" />
          </span>
        )}
      </button>
    </HoverTip>
  );
}

/** One planned post on the Plan timeline. Drag it to another day. */
export function PlanTile({
  cut, mark, time, problems, selected, draggable, onSelect, onDragStart, onDragEnd,
}: {
  cut: ReelCutView;
  mark: PlaceMark;
  time: string;
  problems: PlanProblem[];
  selected: boolean;
  draggable: boolean;
  onSelect: () => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}) {
  const dragged = useDraggedRef();
  return (
    <TimelineTile
      cover={<CutCover cut={cut} />}
      name={cut.title}
      mark={mark}
      time={time}
      caption={(cut.caption ?? "").trim() || undefined}
      collabs={cut.plan?.collaborators.length ?? 0}
      problems={problems}
      selected={selected}
      draggable={draggable}
      dimmed={dragged === cut.ref}
      onSelect={onSelect}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    />
  );
}
