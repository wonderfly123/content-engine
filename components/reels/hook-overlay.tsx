"use client";

import { useEffect, useRef } from "react";
import { clampHookPos } from "@/lib/reels/hook-placement";
import { previewLayout } from "@/lib/reels/text-layout";
import { DEFAULT_HOOK_SIZE, HOUSE_PALETTE, colorHex } from "@/lib/reels/text-style";

/** House yellow: the opening text's colour when none was chosen. */
export const HOOK_COLOR = HOUSE_PALETTE.colors[0].hex;

/** Helvetica first (the house look), as close as a browser gets to the Nimbus Sans Bold the render uses. */
const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

interface TextBlockProps {
  text: string;
  /** Centre of the block, as a percentage of the frame. */
  x: number;
  y: number;
  /** Font size, percent of the frame width. */
  size: number;
  /** A palette colour name. */
  color: string;
  /** When given, the block can be dragged; called with the new centre. `axis: "y"` keeps x where it is. */
  onMove?: (x: number, y: number) => void;
  axis?: "both" | "y";
  /** Called once when a drag ends. */
  onDone?: () => void;
  label?: string;
}

/**
 * Words over a 9:16 frame, drawn as the render burns them: the lines are wrapped by the same width table the render job
 * uses (lib/reels/text-layout.ts), so they break at the same words; the font size and line height are the same share of
 * the frame width (container query units); the block is centred on (x%, y%). The parent must be `position: relative`
 * with `containerType: 'inline-size'`. Without `onMove` it lets every press through to the video beneath.
 */
export function TextBlock({ text, x, y, size, color, onMove, axis = "both", onDone, label }: TextBlockProps) {
  const start = useRef({ px: 0, py: 0, x: 0, y: 0, w: 1, h: 1 });
  // The drag is followed on the window; the latest callback lives here so a drag never acts on a stale one.
  const live = useRef<(e: PointerEvent) => void>(() => undefined);
  useEffect(() => {
    live.current = (e) => {
      const s = start.current;
      const nx = axis === "y" ? s.x : s.x + ((e.clientX - s.px) / s.w) * 100;
      onMove?.(nx, s.y + ((e.clientY - s.py) / s.h) * 100);
    };
  });

  const grab = (e: React.PointerEvent<HTMLDivElement>) => {
    const frame = e.currentTarget.parentElement?.getBoundingClientRect();
    if (!onMove || !frame || frame.width === 0 || frame.height === 0) return;
    e.stopPropagation();
    e.preventDefault();
    start.current = { px: e.clientX, py: e.clientY, x, y, w: frame.width, h: frame.height };
    const el = e.currentTarget;
    el.style.cursor = "grabbing";
    const onMoveWin = (ev: PointerEvent) => live.current(ev);
    const onUp = () => {
      el.style.cursor = "";
      onDone?.();
      window.removeEventListener("pointermove", onMoveWin);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMoveWin);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const layout = previewLayout(text, size);
  return (
    <div
      onPointerDown={onMove ? grab : undefined}
      onClick={onMove ? (e) => e.stopPropagation() : undefined}
      className={`absolute text-center font-bold ${onMove ? `${axis === "y" ? "cursor-ns-resize" : "cursor-grab"} touch-none select-none` : "pointer-events-none"}`}
      style={{
        left: `${x}%`,
        top: `${y}%`,
        transform: "translate(-50%, -50%)",
        width: "max-content",
        color: colorHex(color),
        fontFamily: FONT,
        fontSize: `${layout.fontCqw}cqw`,
        lineHeight: `${layout.lineCqw}cqw`,
      }}
      aria-label={onMove ? label : undefined}
    >
      {/* One element per wrapped line, never wrapped again by the browser: the breaks are the render's. An empty line keeps its height. */}
      {layout.lines.map((line, i) => (
        <div key={i} style={{ whiteSpace: "pre", minHeight: `${layout.lineCqw}cqw` }}>{line}</div>
      ))}
    </div>
  );
}

interface HookOverlayProps {
  text: string;
  x: number;
  y: number;
  /** Percent of the frame width; the house 7 when not given. */
  size?: number;
  /** A palette colour name; yellow when not given. */
  color?: string;
  /** When given, the text can be dragged; called with the new centre (already clamped). */
  onMove?: (x: number, y: number) => void;
}

/** The opening text over a 9:16 frame (see TextBlock). */
export function HookOverlay({ text, x, y, size = DEFAULT_HOOK_SIZE, color = HOUSE_PALETTE.fallback, onMove }: HookOverlayProps) {
  return (
    <TextBlock text={text} x={x} y={y} size={size} color={color} label="Opening text. Drag to move it."
      onMove={onMove ? (nx, ny) => { const p = clampHookPos(nx, ny); onMove(p.x, p.y); } : undefined} />
  );
}
