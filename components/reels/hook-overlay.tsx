"use client";

import { useEffect, useRef } from "react";
import { clampHookPos } from "@/lib/reels/hook-placement";

/** House yellow. The one fixed style for opening text: bold, centred, no outline, no shadow. */
export const HOOK_COLOR = "#E3A838";

interface HookOverlayProps {
  text: string;
  /** Centre of the text, as a percentage of the frame. */
  x: number;
  y: number;
  /** When given, the text can be dragged; called with the new centre (already clamped). */
  onMove?: (x: number, y: number) => void;
}

/**
 * The opening text over a 9:16 frame. The parent must be `position: relative` with `containerType: 'inline-size'`,
 * so the text scales with the frame. Without `onMove` it lets every press through to the video beneath.
 */
export function HookOverlay({ text, x, y, onMove }: HookOverlayProps) {
  const start = useRef({ px: 0, py: 0, x: 0, y: 0, w: 1, h: 1 });
  // The drag is followed on the window; the latest callback lives here so a drag never acts on a stale one.
  const live = useRef<(e: PointerEvent) => void>(() => undefined);
  useEffect(() => {
    live.current = (e) => {
      const s = start.current;
      const p = clampHookPos(s.x + ((e.clientX - s.px) / s.w) * 100, s.y + ((e.clientY - s.py) / s.h) * 100);
      onMove?.(p.x, p.y);
    };
  });
  const dragging = useRef(false);

  const grab = (e: React.PointerEvent<HTMLDivElement>) => {
    const frame = e.currentTarget.parentElement?.getBoundingClientRect();
    if (!onMove || !frame || frame.width === 0 || frame.height === 0) return;
    e.stopPropagation();
    e.preventDefault();
    start.current = { px: e.clientX, py: e.clientY, x, y, w: frame.width, h: frame.height };
    dragging.current = true;
    const el = e.currentTarget;
    el.style.cursor = "grabbing";
    const onMoveWin = (ev: PointerEvent) => live.current(ev);
    const onUp = () => {
      dragging.current = false;
      el.style.cursor = "";
      window.removeEventListener("pointermove", onMoveWin);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMoveWin);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <div
      onPointerDown={onMove ? grab : undefined}
      onClick={onMove ? (e) => e.stopPropagation() : undefined}
      className={`absolute whitespace-pre-line text-center font-bold leading-tight ${onMove ? "cursor-grab touch-none select-none" : "pointer-events-none"}`}
      style={{
        left: `${x}%`,
        top: `${y}%`,
        transform: "translate(-50%, -50%)",
        width: "max-content",
        maxWidth: "88%",
        color: HOOK_COLOR,
        fontSize: "clamp(8px, 7cqw, 40px)",
      }}
      aria-label={onMove ? "Opening text. Drag to move it." : undefined}
    >
      {text}
    </div>
  );
}
