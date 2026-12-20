"use client";

import { useEffect, useRef, useState } from "react";
import { CORNERS, SIDES, barBelow, isCorner, keepInFrame, movedTo, nudgeOf, pastSlop, resized, sizeLabel, steppedSize, widestLinePct, type BoxDragStart, type BoxHandle } from "@/lib/reels/text-box";
import { previewLayout } from "@/lib/reels/text-layout";
import { colorHex, textPalette } from "@/lib/reels/text-style";
import { HoverTip } from "@/components/ui/hover-tip";

/** Helvetica first (the house look), as close as a browser gets to the Nimbus Sans Bold the render uses. */
export const TEXT_FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

/** Which box on the video is selected: the opening text, the captions, or none. */
export type TextBoxKind = "hook" | "captions";

/**
 * The selected box over one player. A press anywhere outside a box (on the video, its controls or the rest of the page)
 * deselects it. `onSelect` runs when a box is selected (the review pauses the video then, so the words stay put).
 */
export function useTextBoxSelection(onSelect?: () => void) {
  const [selected, setSelected] = useState<TextBoxKind | null>(null);
  useEffect(() => {
    if (!selected) return;
    const off = (e: PointerEvent) => {
      if (!(e.target instanceof Element && e.target.closest("[data-text-box]"))) setSelected(null);
    };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [selected]);
  return {
    selected,
    /** Props for one box: whether it is selected, and selecting or deselecting it. */
    of: (kind: TextBoxKind) => ({
      selected: selected === kind,
      onSelect: (on: boolean) => {
        setSelected(on ? kind : null);
        if (on) onSelect?.();
      },
    }),
    clear: () => setSelected(null),
  };
}

export interface TextBoxProps {
  text: string;
  /** Centre, percent of the frame. */
  x: number;
  y: number;
  /** Font size and box width, percent of the frame width. */
  size: number;
  width: number;
  /** A palette colour name. */
  color: string;
  /** "y": the box only moves up and down (captions). */
  axis?: "both" | "y";
  selected: boolean;
  onSelect: (on: boolean) => void;
  /** The new centre, not clamped (the caller keeps it in its range). */
  onMove: (x: number, y: number) => void;
  /** Size, width or colour changed. Without it the box only moves (no handles, no colour bar). */
  onStyle?: (style: { size?: number; width?: number; color?: string }) => void;
  /** Double-click (or Enter) edits the words in place; without it the words cannot be edited here. */
  onEditText?: (text: string) => void;
  /** Enter adds a line break (opening text). Otherwise Enter saves and line breaks are not kept (captions). */
  multiline?: boolean;
  maxLength?: number;
  /** A gesture finished (a drag let go, a colour picked, words saved, an arrow key released): time to save. */
  onDone?: () => void;
  /** The brand, for its palette. */
  brand?: string;
  /** What the words are, for screen readers and the bar: "opening text" or "captions". */
  what: string;
  /**
   * The video already has exactly these words burned in: the box is there to click and change, but its words are not
   * drawn a second time (they show again as soon as anything changes, because the video then no longer has them).
   */
  ghost?: boolean;
}

const DOUBLE_TAP_MS = 400;

/**
 * Words over a 9:16 frame that the reviewer edits on the video. Drawn as the render burns them (the lines come from
 * the same wrap table, at the box's width), so the preview breaks lines where the video will. Click to select it; drag
 * it to move it; when selected, a corner makes the words bigger or smaller, a side makes the box narrower or wider
 * (fewer or more words on each line), and a small bar next to it picks the colour. Double-click (or double-tap, or
 * Enter) edits the words in place: Enter adds a line break (or saves, for captions), Escape cancels, clicking away saves.
 * Arrow keys nudge the selected box. The parent must be `position: relative` with `containerType: 'inline-size'`.
 */
export function TextBox(props: TextBoxProps) {
  const { text, x, y, size, width, color, axis = "both", selected, onSelect, onStyle, onEditText, multiline = true, maxLength, brand, what, ghost } = props;
  // Drags are followed on the window; they read the latest props here, so they never act on a stale value or callback.
  const live = useRef(props);
  live.current = props;
  const box = useRef<HTMLDivElement | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  draftRef.current = draft;
  const lastTap = useRef({ at: 0, x: 0, y: 0 });
  const editing = draft !== null;

  // The selected box takes the keyboard (arrow keys nudge it).
  useEffect(() => {
    if (selected && !editing) box.current?.focus({ preventScroll: true });
  }, [selected, editing]);

  const startEdit = () => {
    if (live.current.onEditText) setDraft(live.current.text);
  };
  /** Ends editing; `refocus` gives the keyboard back to the box (Enter), not when the reviewer clicked somewhere else. */
  const finish = (save: boolean, refocus = false) => {
    const value = draftRef.current;
    if (value === null) return;
    draftRef.current = null;
    setDraft(null);
    if (save && value !== live.current.text) {
      live.current.onEditText?.(value);
      live.current.onDone?.();
    }
    if (refocus) box.current?.focus({ preventScroll: true });
  };

  // Escape is caught before anything else on the page sees it (a dialog would close on it): it cancels the words being
  // edited, or deselects the box.
  useEffect(() => {
    if (!selected && !editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !(e.target instanceof Node) || !box.current?.contains(e.target)) return;
      e.stopPropagation();
      e.preventDefault();
      if (draftRef.current !== null) {
        draftRef.current = null;
        setDraft(null);
        box.current?.focus({ preventScroll: true });
      } else live.current.onSelect(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [selected, editing]);

  /** A move (handle null) or a resize from a handle, followed on the window until the pointer is let go. */
  const drag = (e: React.PointerEvent, handle: BoxHandle | null) => {
    const frame = box.current?.parentElement?.getBoundingClientRect();
    const b = box.current?.getBoundingClientRect();
    if (!frame || !b || frame.width === 0 || frame.height === 0 || e.button > 0) return;
    e.stopPropagation();
    e.preventDefault();
    const p = live.current;
    if (!p.selected) p.onSelect(true);
    const s: BoxDragStart = { px: e.clientX, py: e.clientY, cx: b.left + b.width / 2, cy: b.top + b.height / 2, frameW: frame.width, frameH: frame.height, x: p.x, y: p.y, size: p.size, width: p.width };
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved && !pastSlop(s, ev.clientX, ev.clientY)) return;
      moved = true;
      const cur = live.current;
      if (handle) cur.onStyle?.(resized(s, handle, ev.clientX, ev.clientY));
      else {
        const m = movedTo(s, ev.clientX, ev.clientY);
        cur.onMove(cur.axis === "y" ? s.x : m.x, m.y);
      }
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (moved) {
        // The click that ends a drag lands on whatever is under the pointer (often the video, whose click plays it and
        // so hides the opening text): it is swallowed, so a move or resize never starts playback.
        swallowNextClick();
        live.current.onDone?.();
        return;
      }
      // A tap on the words: a second one soon after, in the same place, edits them (works for touch too).
      if (handle || ev.type === "pointercancel") return;
      const now = Date.now();
      const t = lastTap.current;
      if (now - t.at < DOUBLE_TAP_MS && Math.hypot(ev.clientX - t.x, ev.clientY - t.y) < 12) {
        lastTap.current = { at: 0, x: 0, y: 0 };
        startEdit();
      } else lastTap.current = { at: now, x: ev.clientX, y: ev.clientY };
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (editing || e.target !== box.current) return;
    const n = nudgeOf(e.key, e.shiftKey);
    if (n) {
      e.preventDefault();
      e.stopPropagation();
      onSelect(true);
      props.onMove(axis === "y" ? x : x + n.dx, y + n.dy);
    } else if (onStyle && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === "-" || e.key === "=" || e.key === "+")) {
      e.preventDefault();
      e.stopPropagation();
      const next = steppedSize(size, e.key === "-" ? -1 : 1);
      if (next !== size) onStyle({ size: next });
      props.onDone?.();
    } else if (e.key === "Enter" && onEditText) {
      e.preventDefault();
      e.stopPropagation();
      startEdit();
    } else if (e.key === "Backspace" || e.key === "Delete") {
      // Never a clip edit's shortcut while the words have the keyboard.
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const layout = previewLayout(editing ? draft || " " : text, size, width);
  const hex = colorHex(color, textPalette(brand));
  // Display only: the saved centre may sit where the words would run past an edge; they are drawn kept inside the frame.
  const shownX = keepInFrame(x, widestLinePct(layout.lines, size));
  const handles = selected && !editing && Boolean(onStyle);
  return (
    <div
      ref={box}
      data-text-box=""
      role="group"
      tabIndex={0}
      aria-label={`${what[0].toUpperCase()}${what.slice(1)}. ${onStyle ? "Drag to move it, drag a corner or press the minus and plus buttons to resize it, drag a side to fit more or fewer words on a line. Minus and plus keys also resize it." : "Drag to move it."}${onEditText ? " Double-click or press Enter to change the words." : ""}`}
      onPointerDown={editing ? undefined : (e) => drag(e, null)}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => { if (e.target === box.current && !selected) onSelect(true); }}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => { if (!editing && nudgeOf(e.key, false)) props.onDone?.(); }}
      className={`absolute text-center font-bold outline-none touch-none select-none ${selected && !editing ? (axis === "y" ? "cursor-ns-resize" : "cursor-move") : ""}`}
      style={{
        left: `${shownX}%`, top: `${y}%`, transform: "translate(-50%, -50%)", width: `${layout.widthCqw}cqw`,
        color: ghost && !editing ? "transparent" : hex, fontFamily: TEXT_FONT, fontSize: `${layout.fontCqw}cqw`, lineHeight: `${layout.lineCqw}cqw`,
        // Unselected, only the words themselves take a press; the rest of the box lets it through to the video.
        pointerEvents: selected || editing ? "auto" : "none",
      }}
    >
      {editing ? (
        <textarea
          autoFocus
          value={draft}
          maxLength={maxLength}
          rows={layout.lines.length}
          aria-label={`The words of the ${what}`}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraft(multiline ? e.target.value : e.target.value.replace(/\s*\n\s*/g, " "))}
          onBlur={() => finish(true)}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              finish(true, true);
            }
          }}
          className="block w-full resize-none overflow-hidden rounded-sm border-0 bg-black/40 p-0 text-center outline-2 outline-white"
          style={{ font: "inherit", color: hex, lineHeight: "inherit", height: `${layout.lines.length * layout.lineCqw}cqw`, whiteSpace: "pre-wrap" }}
        />
      ) : (
        layout.lines.map((line, i) => (
          // One element per wrapped line, never wrapped again by the browser: the breaks are the render's. An empty line keeps its height.
          <div key={i} style={{ whiteSpace: "pre", minHeight: `${layout.lineCqw}cqw` }}>
            <span style={{ pointerEvents: "auto", cursor: selected ? undefined : "pointer" }}>{line}</span>
          </div>
        ))
      )}
      {selected && !editing && (
        <div aria-hidden="true" className="pointer-events-none absolute -inset-1 rounded-sm border border-dashed border-white shadow-[0_0_0_1px_rgba(0,0,0,0.55)]" />
      )}
      {/* Sides after corners, so above them: on a one-line box the side grab points are kept short enough to leave the corner dots free. */}
      {handles && [...CORNERS, ...SIDES].map((h) => <Handle key={h} handle={h} onPointerDown={(e) => drag(e, h)} />)}
      {handles && (
        <StyleBar
          color={color}
          size={size}
          brand={brand}
          what={what}
          below={barBelow(y)}
          onPick={(c) => { onStyle?.({ color: c }); props.onDone?.(); }}
          onStep={(d) => { onStyle?.({ size: steppedSize(size, d) }); props.onDone?.(); }}
        />
      )}
    </div>
  );
}

/** Swallows the click the browser sends when a drag is let go (it comes right after the pointer is let go). */
function swallowNextClick() {
  const swallow = (e: MouseEvent) => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, true), 0);
}

const CURSOR: Record<BoxHandle, string> = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", w: "ew-resize", e: "ew-resize" };

/**
 * A grab point just outside the outline: a 28 px hit area around a small visible dot (corners) or pill (sides). A side's
 * hit area is never taller than the box less 10 px, and sits above the corners: on a short box (one caption line is
 * about 20 px) a full 28 px side area would cover both corner dots, so pressing a corner changed the width instead of
 * the size.
 */
function Handle({ handle, onPointerDown }: { handle: BoxHandle; onPointerDown: (e: React.PointerEvent) => void }) {
  const left = handle.includes("w") ? "-4px" : handle.includes("e") ? "calc(100% + 4px)" : "50%";
  const top = handle.startsWith("n") ? "-4px" : handle.startsWith("s") ? "calc(100% + 4px)" : "50%";
  const corner = isCorner(handle);
  return (
    <div
      aria-hidden="true"
      onPointerDown={onPointerDown}
      onClick={(e) => e.stopPropagation()}
      className={`absolute flex w-7 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center ${corner ? "z-10 h-7" : "z-[15]"}`}
      style={{ left, top, cursor: CURSOR[handle], ...(corner ? {} : { height: "clamp(8px, calc(100% - 10px), 28px)" }) }}
    >
      <span className={`block rounded-full border border-black/60 bg-white shadow ${isCorner(handle) ? "h-2.5 w-2.5" : "h-4 w-1.5"}`} />
    </div>
  );
}

/** Floating next to the selected box: the brand's colours, then a size stepper (smaller, the size in pixels, bigger). */
function StyleBar({ color, size, brand, what, below, onPick, onStep }: { color: string; size: number; brand?: string; what: string; below: boolean; onPick: (name: string) => void; onStep: (direction: 1 | -1) => void }) {
  const step = "flex h-6 w-6 items-center justify-center rounded-full text-base font-bold leading-none text-white hover:bg-white/20 disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent";
  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="absolute left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/75 px-2 py-1.5 shadow-md"
      style={below ? { top: "calc(100% + 16px)" } : { bottom: "calc(100% + 16px)" }}
    >
      <div role="radiogroup" aria-label={`Colour of the ${what}`} className="flex gap-1.5">
        {textPalette(brand).colors.map((c) => (
          <HoverTip key={c.name} content={c.label}><button
            type="button"
            role="radio"
            aria-checked={color === c.name}
            aria-label={c.label}
            onClick={() => onPick(c.name)}
            className={`h-6 w-6 rounded-full border border-white/70 ${color === c.name ? "ring-2 ring-white ring-offset-2 ring-offset-black/75" : ""}`}
            style={{ backgroundColor: c.hex }}
          /></HoverTip>
        ))}
      </div>
      <div aria-hidden="true" className="h-4 w-px bg-white/30" />
      <div role="group" aria-label={`Size of the ${what}`} className="flex items-center">
        <HoverTip content="Smaller"><button type="button" aria-label={`Make the ${what} smaller`} disabled={steppedSize(size, -1) === size} onClick={() => onStep(-1)} className={step}>&minus;</button></HoverTip>
        <span aria-live="polite" className="w-7 text-center text-xs font-medium text-white tabular-nums">{sizeLabel(size)}</span>
        <HoverTip content="Bigger"><button type="button" aria-label={`Make the ${what} bigger`} disabled={steppedSize(size, 1) === size} onClick={() => onStep(1)} className={step}>+</button></HoverTip>
      </div>
    </div>
  );
}
