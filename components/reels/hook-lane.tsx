"use client";

import { useEffect, useRef } from "react";
import { clampHookSeconds } from "@/lib/reels/hook-placement";

export interface HookLaneProps {
  text: string;
  seconds: number;
  /** The longest the text can show right now: 10 s, or the cut if that is shorter. */
  max: number;
  onChange: (seconds: number) => void;
}

/**
 * The opening text's lane on the clip timeline: a bar from 0 s to the text's length, with its right edge as a drag handle.
 * Kept apart from the clip gestures; it only ever changes one number.
 */
export function HookLane({ text, seconds, max, onChange, pad, pps }: HookLaneProps & { pad: number; pps: number }) {
  const start = useRef({ x: 0, seconds: 0 });
  // The drag is followed on the window; the latest props live here so a drag never acts on a stale zoom or callback.
  const live = useRef<(e: PointerEvent) => void>(() => undefined);
  useEffect(() => {
    live.current = (e) => onChange(clampHookSeconds(start.current.seconds + (e.clientX - start.current.x) / pps, max));
  });

  const grab = (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    start.current = { x: e.clientX, seconds };
    const onMove = (ev: PointerEvent) => live.current(ev);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <div className="relative mt-2 h-6" role="presentation">
      <div
        className="absolute top-0 flex h-full items-center overflow-hidden rounded border border-primary/40 bg-primary/10 text-[10px]"
        style={{ left: pad, width: Math.max(seconds * pps - 2, 2) }}
        aria-label={`Opening text, ${seconds.toFixed(1)} seconds`}
      >
        <span className="min-w-0 flex-1 truncate pl-1.5"><span className="text-muted-foreground">Opening text · </span>{text}</span>
        <span className="shrink-0 pl-1 pr-3 tabular-nums">{seconds.toFixed(1)}s</span>
        <div onPointerDown={grab} className="absolute inset-y-0 right-0 w-2 cursor-ew-resize touch-none bg-primary" aria-label="Drag to change how long the opening text shows" />
      </div>
    </div>
  );
}
