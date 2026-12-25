"use client";

import { useEffect, useRef, useState } from "react";
import { CutCover } from "@/components/organic/cut-cover";
import { dragSnapshot } from "./plan-drag";

/**
 * Where a dragged cut will land: its cover at timeline-tile size, faint, with a dashed orange outline and the time it
 * will get (none for the strip). It pops in (a little large and clear, settling to size) unless motion is reduced.
 */
export function PlanGhost({ cut, time }: { cut: Parameters<typeof CutCover>[0]["cut"]; time?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  // The cover as the source tile drew it, so it shows at once instead of loading again in every cell.
  const [snap] = useState(dragSnapshot);
  useEffect(() => {
    if (!snap || !("canvas" in snap) || !canvas.current) return;
    canvas.current.width = snap.canvas.width;
    canvas.current.height = snap.canvas.height;
    canvas.current.getContext("2d")?.drawImage(snap.canvas, 0, 0);
  }, [snap]);
  useEffect(() => {
    const node = el.current;
    if (!node || typeof node.animate !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const a = node.animate(
      [{ transform: "scale(1.12)", opacity: 0 }, { transform: "scale(1)", opacity: 0.6 }],
      { duration: 140, easing: "ease-out" },
    );
    return () => a.cancel();
  }, []);
  return (
    <div ref={el} className="pointer-events-none relative aspect-[3/4] w-full overflow-hidden rounded-md bg-muted opacity-60 outline-dashed outline-2 -outline-offset-2 outline-orange-500 branded:outline-primary" aria-hidden="true">
      {snap && "canvas" in snap ? (
        <canvas ref={canvas} className="block h-full w-full object-cover" />
      ) : snap ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={snap.src} alt="" draggable={false} className="block h-full w-full object-cover" />
      ) : (
        <CutCover cut={cut} />
      )}
      {time && <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-1 pb-0.5 pt-2 text-[9px] font-medium leading-none tabular-nums text-white">{time}</span>}
    </div>
  );
}
