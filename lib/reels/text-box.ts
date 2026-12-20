/**
 * The maths behind the text boxes on the video (components/reels/text-box.tsx): opening text and captions are boxes the
 * reviewer drags to move, drags by a corner to make the words bigger or smaller, and drags by a side to make the box
 * narrower or wider (fewer or more words on each line). Pure: pointer positions in screen pixels in, the cut's own
 * settings out (percent of the frame), clamped to what the render takes. The browser never sends pixels anywhere.
 */
import { TEXT_FRAME_WIDTH, fontPxOf, textWidth } from "./text-layout";
import { clampTextSize, clampTextWidth } from "./text-style";

/** A corner (sizes the words) or a side (sets the box width). */
export type BoxHandle = "nw" | "ne" | "sw" | "se" | "w" | "e";
export const CORNERS: readonly BoxHandle[] = ["nw", "ne", "sw", "se"];
export const SIDES: readonly BoxHandle[] = ["w", "e"];
export const isCorner = (h: BoxHandle): boolean => h.length === 2;

/** Where a drag started: the pointer, the box's centre (both screen pixels), the frame's size and the box's settings then. */
export interface BoxDragStart {
  px: number;
  py: number;
  cx: number;
  cy: number;
  frameW: number;
  frameH: number;
  /** Centre, percent of the frame. */
  x: number;
  y: number;
  /** Font size and box width, percent of the frame width. */
  size: number;
  width: number;
}

/** A pointer that moved less than this many pixels made a click, not a drag: nothing moves. */
export const DRAG_SLOP_PX = 3;

const dist = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by);

/** Whether the pointer has gone far enough from where it was pressed to count as a drag. */
export const pastSlop = (s: Pick<BoxDragStart, "px" | "py">, px: number, py: number): boolean => dist(s.px, s.py, px, py) >= DRAG_SLOP_PX;

/** The new centre after dragging the box by the pointer (percent of the frame, not clamped: the caller keeps it in its range). */
export function movedTo(s: BoxDragStart, px: number, py: number): { x: number; y: number } {
  if (!(s.frameW > 0) || !(s.frameH > 0)) return { x: s.x, y: s.y };
  return { x: s.x + ((px - s.px) / s.frameW) * 100, y: s.y + ((py - s.py) / s.frameH) * 100 };
}

/**
 * The font size after dragging a corner: the size grows with the pointer's distance from the box's centre, so pulling a
 * corner out makes the words bigger and pushing it in makes them smaller. Kept from 3 to 14 and snapped to 0.1.
 */
export function sizeFromCorner(s: BoxDragStart, px: number, py: number): number {
  const before = dist(s.px, s.py, s.cx, s.cy);
  if (before < 1) return clampTextSize(s.size, s.size);
  return clampTextSize((s.size * dist(px, py, s.cx, s.cy)) / before, s.size);
}

/**
 * The box width after dragging a side. The box stays centred where it is, so it grows on both sides: moving the right
 * side out by d pixels makes the box 2d wider (the left side the same, mirrored). Kept from 30 to 95, snapped to 0.5.
 */
export function widthFromSide(s: BoxDragStart, side: "w" | "e", px: number): number {
  if (!(s.frameW > 0)) return clampTextWidth(s.width, s.width);
  const out = side === "e" ? px - s.px : s.px - px;
  return clampTextWidth(s.width + ((2 * out) / s.frameW) * 100, s.width);
}

/** What one drag changes, by handle: a corner the size, a side the width. */
export function resized(s: BoxDragStart, handle: BoxHandle, px: number, py: number): { size: number } | { width: number } {
  return isCorner(handle) ? { size: sizeFromCorner(s, px, py) } : { width: widthFromSide(s, handle as "w" | "e", px) };
}

/** The size one step bigger (1) or smaller (-1): 0.5 a step, kept from 3 to 14 like a corner drag, so it stops at the limits. */
export const steppedSize = (size: number, direction: 1 | -1): number => clampTextSize(size + direction * 0.5, size);

/** The size as the reviewer reads it: pixels on the 1080-wide frame. */
export const sizeLabel = (size: number): number => Math.round(size * 10.8);

/** An arrow key's nudge of the selected box, percent of the frame: 0.5 a press, 2 with Shift. Null for any other key. */
export function nudgeOf(key: string, shift: boolean): { dx: number; dy: number } | null {
  const step = shift ? 2 : 0.5;
  switch (key) {
    case "ArrowLeft": return { dx: -step, dy: 0 };
    case "ArrowRight": return { dx: step, dy: 0 };
    case "ArrowUp": return { dx: 0, dy: -step };
    case "ArrowDown": return { dx: 0, dy: step };
    default: return null;
  }
}

/** The floating colour bar goes above the box, or below it when the box is near the top of the frame. */
export const barBelow = (y: number): boolean => y < 22;

/** The widest line of wrapped words, percent of the frame width (the words themselves, not the box they are centred in). */
export const widestLinePct = (lines: readonly string[], sizePct: number): number => {
  const fontPx = fontPxOf(sizePct);
  return (Math.max(0, ...lines.map((l) => textWidth(l, fontPx))) / TEXT_FRAME_WIDTH) * 100;
};

/**
 * Display only (the saved placement and the render are untouched): the centre, percent of the frame width, moved in just
 * enough that words `wordsPct` wide stay inside the frame. Words wider than the frame stay centred.
 */
export function keepInFrame(x: number, wordsPct: number): number {
  if (!(wordsPct < 100)) return 50;
  const half = wordsPct / 2;
  return Math.min(100 - half, Math.max(half, x));
}
