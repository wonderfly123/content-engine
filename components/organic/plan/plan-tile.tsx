"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Clapperboard, Grid3x3, Images, CircleDot, FlaskConical } from "lucide-react";
import { coverPhotoUrl, isPicture, slideUrl, THUMB_NAME } from "@/components/reels/picture-logic";
import { mediaUrl } from "@/components/reels/shared";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { SEASON_LABELS, type PlanSeason } from "@/lib/reels/plan";
import { hasBlocker, type PlaceMark, type PlanProblem } from "@/lib/reels/plan-layout";
import type { ReelCutView } from "@/lib/reels/stores/types";

/** The hover language of the cut cards: a small lift and an orange glow; none when motion is reduced. */
export const LIFT =
  "transition-[transform,box-shadow] duration-200 ease-out hover:-translate-y-1 hover:shadow-[0_0_0_2px_rgb(251_146_60),0_10px_28px_-6px_rgb(249_115_22_/_0.55)] focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_rgb(251_146_60)] motion-reduce:transition-none motion-reduce:hover:translate-y-0";

export const SEASON_COLORS: Record<PlanSeason, string> = {
  xmas: "bg-red-500",
  fall: "bg-orange-500",
  winter: "bg-sky-500",
  ever: "bg-emerald-500",
};

const MARKS: Record<PlaceMark, { icon: typeof Grid3x3; label: string }> = {
  grid: { icon: Grid3x3, label: "Reels and grid" },
  reels: { icon: Clapperboard, label: "Reels tab only" },
  carousel: { icon: Images, label: "Carousel or picture, on the grid" },
  story: { icon: CircleDot, label: "Story" },
  trial: { icon: FlaskConical, label: "Trial Reel" },
};
export const markLabel = (mark: PlaceMark): string => MARKS[mark].label;

/** A cut's cover, loaded once it is near the screen: the cover photo or cover frame of a video, the first picture of a carousel. */
export function LazyCover({ cut }: { cut: ReelCutView }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (near || !el) return;
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) setNear(true); }, { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  const base = "h-full w-full object-cover";
  const photo = coverPhotoUrl(cut);
  return (
    <span ref={ref} className="block h-full w-full bg-black">
      {near && photo && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photo} alt="" draggable={false} className={base} />
      )}
      {near && !photo && (isPicture(cut) ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={failed ? slideUrl(cut, cut.slides[0] ?? "slide-01.jpg") : slideUrl(cut, THUMB_NAME)} alt="" draggable={false} onError={() => setFailed(true)} className={base} />
      ) : (
        <video src={`${mediaUrl(cut, cut.final ?? cut.preview)}#t=${(cut.coverAt ?? 1).toFixed(2)}`} muted playsInline preload="metadata" className={cn(base, "pointer-events-none")} />
      ))}
    </span>
  );
}

/** One planned post on the timeline: its cover, where it goes, and a mark when something is wrong. Drag it to another day. */
export function PlanTile({
  cut, mark, time, season, problems, selected, draggable, onSelect, onDragStart, onDragEnd,
}: {
  cut: ReelCutView;
  mark: PlaceMark;
  time: string;
  /** The post's tag: shown as a thin bar along the tile's bottom edge. */
  season?: PlanSeason;
  problems: PlanProblem[];
  selected: boolean;
  draggable: boolean;
  onSelect: () => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}) {
  const { icon: Icon, label } = MARKS[mark];
  const blocked = hasBlocker(problems);
  const said = [cut.title, time, label, ...(season ? [SEASON_LABELS[season]] : []), ...problems.map((p) => p.text)].join(". ");
  return (
    <TooltipProvider delayDuration={250} skipDelayDuration={150}>
    <Tooltip>
    <TooltipTrigger asChild>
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
        selected && "shadow-[0_0_0_2px_rgb(249_115_22)]",
      )}
    >
      <LazyCover cut={cut} />
      <span className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/70 to-transparent px-1 pb-0.5 pt-2 text-[9px] font-medium leading-none text-white">
        <span className="tabular-nums">{time}</span>
        <Icon className="h-3 w-3" aria-hidden="true" />
      </span>
      {season && <span className={cn("absolute inset-x-0 bottom-0 h-[3px]", SEASON_COLORS[season])} aria-hidden="true" />}
      {problems.length > 0 && (
        <span className={cn("absolute right-0.5 top-0.5 rounded-full p-0.5", blocked ? "bg-destructive text-white" : "bg-amber-400 text-black")} aria-hidden="true">
          <AlertTriangle className="h-2.5 w-2.5" />
        </span>
      )}
    </button>
    </TooltipTrigger>
    <TooltipContent side="bottom" sideOffset={6} className="max-w-60 px-3 py-2 text-left">
      <div className="text-[13px] font-semibold leading-snug">{cut.title}</div>
      <div className="mt-1 flex items-center gap-1.5 text-[11px] opacity-80">
        <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span className="tabular-nums">{time}</span>
        <span aria-hidden="true">·</span>
        <span>{label}</span>
      </div>
      {season && (
        <div className="mt-1 flex items-center gap-1.5 text-[11px] opacity-80">
          <span className={cn("h-2 w-2 shrink-0 rounded-full", SEASON_COLORS[season])} aria-hidden="true" />
          {SEASON_LABELS[season]}
        </div>
      )}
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
    </TooltipContent>
    </Tooltip>
    </TooltipProvider>
  );
}
