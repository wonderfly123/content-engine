"use client";

import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import {
  adjustBoxes, canMove, frameCss, hasFrame, isCropped, parseSlideFrame, shownShare, SLIDE_ZOOM_MAX, SLIDE_ZOOM_MIN, SLIDE_ZOOM_STEP,
  type PictureSize, type SlideFrame,
} from "@/lib/reels/slide-frame";
import type { ReelCutView } from "@/lib/reels/stores/types";
import type { SlideFrameDraft } from "./use-slide-frame";

type Post = ReelCutView["slideSize"];
const frameOrDefault = (post: Post): PictureSize | undefined => post ?? undefined;

/** The style that shows a clean picture framed inside a box of the post's shape; undefined when it shows whole (the plain picture). */
export const framedImageStyle = (frame: SlideFrame | null, picture: PictureSize | null | undefined, post: Post): CSSProperties | undefined =>
  isCropped(frame, picture, frameOrDefault(post)) ? { position: "absolute", maxWidth: "none", ...frameCss(frame, picture, frameOrDefault(post)) } : undefined;

/** The style that shows the whole clean picture contained in the box (adjusting a slide): the box keeps its size. */
export function adjustImageStyle(frame: SlideFrame | null, picture: PictureSize | null | undefined, post: Post): CSSProperties {
  const p = adjustBoxes(frame, picture, frameOrDefault(post)).picture;
  return { position: "absolute", maxWidth: "none", left: `${p.left}%`, top: `${p.top}%`, width: `${p.width}%`, height: `${p.height}%` };
}

/** Arrow keys while adjusting: how far one press moves what shows, as a share of the picture (Shift: five times as far). */
const NUDGE = 0.01;

/**
 * Over the picture on show, under its text (the text boxes are siblings above it, so a double-click on the text never reaches it).
 * Double-click starts adjusting the slide: the whole picture shows with the part outside the post's frame dimmed and the
 * frame's window drawn over it; dragging (or the arrow keys) moves the window, and Done, Escape or another double-click
 * stops. Not adjusting, a picture that can move (zoomed in, or with room on a side) is dragged as before: it follows the
 * pointer, so the centre moves the other way, and stops at its edges. A frame saves when a drag or key press ends.
 */
export function FrameDragLayer({ file, index, draft, picture, post }: { file: string; index: number; draft: SlideFrameDraft; picture: PictureSize | null | undefined; post: Post }) {
  const frame = draft.of(file);
  const adjusting = draft.adjusting === file;
  const box = frameOrDefault(post);
  const movable = canMove(frame, picture, box);
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; w: number; h: number; from: SlideFrame; moved: boolean } | null>(null);
  useEffect(() => { if (adjusting) layer.current?.focus(); }, [adjusting]);
  // Escape leaves adjust mode before the panel or dialog around it sees the key (it would close on it), wherever the focus is.
  const adjust = draft.adjust;
  useEffect(() => {
    if (!adjusting) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      adjust(null);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [adjusting, adjust]);

  const from = (): SlideFrame => frame ?? { zoom: SLIDE_ZOOM_MIN, x: 0.5, y: 0.5 };
  const place = (f: SlideFrame, x: number, y: number, when: "no" | "now") => draft.set(file, parseSlideFrame({ zoom: f.zoom, x, y }, picture, box), when);
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d?.moved) draft.save(file);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!adjusting) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); draft.adjust(null); return; }
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const f = from();
    const by = e.shiftKey ? NUDGE * 5 : NUDGE;
    place(f, f.x + step[0] * by, f.y + step[1] * by, "no");
  };
  const onKeyUp = (e: KeyboardEvent<HTMLDivElement>) => {
    if (adjusting && e.key.startsWith("Arrow")) draft.save(file);
  };

  const view = adjusting ? adjustBoxes(frame, picture, box) : null;
  const win = view?.window;
  return (
    <div
      ref={layer}
      aria-hidden={adjusting ? undefined : true}
      role={adjusting ? "group" : undefined}
      aria-label={adjusting ? `Adjusting what shows on slide ${index + 1}. Drag the frame or use the arrow keys; Escape when done.` : undefined}
      tabIndex={adjusting ? 0 : undefined}
      className={`absolute inset-0 touch-none focus-visible:outline-none ${movable ? "cursor-grab active:cursor-grabbing" : "cursor-default"}`}
      onDoubleClick={() => draft.adjust(adjusting ? null : file)}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onPointerDown={(e) => {
        if (!movable || e.button !== 0) return;
        const rect = e.currentTarget.getBoundingClientRect();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, w: rect.width, h: rect.height, from: from(), moved: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.w === 0 || d.h === 0) return;
        d.moved = true;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (adjusting) {
          // The window follows the pointer over the whole picture.
          const p = adjustBoxes(d.from, picture, box).picture;
          place(d.from, d.from.x + dx / ((d.w * p.width) / 100), d.from.y + dy / ((d.h * p.height) / 100), "no");
        } else {
          // The picture follows the pointer: one box width moves the centre by the share of the picture that shows.
          const share = shownShare(d.from, picture, box);
          place(d.from, d.from.x - (dx / d.w) * share.x, d.from.y - (dy / d.h) * share.y, "no");
        }
      }}
      onPointerUp={end}
      onPointerCancel={end}
    >
      {win && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute rounded-sm outline outline-2 outline-white"
          style={{ left: `${win.left}%`, top: `${win.top}%`, width: `${win.width}%`, height: `${win.height}%`, boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.6)" }}
        />
      )}
      {adjusting && (
        <Button
          type="button" size="sm" className="absolute right-2 top-2 z-10 min-h-9"
          onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onClick={() => draft.adjust(null)}
        >
          Done
        </Button>
      )}
    </div>
  );
}

/** The side panel for the slide on show: how far it is zoomed in, a way back to the whole picture, and how to adjust what shows. */
export function SlideFramePanel({ cut, file, index, draft, disabled }: { cut: Pick<ReelCutView, "slideSize" | "pictureSizes">; file: string; index: number; draft: SlideFrameDraft; disabled?: boolean }) {
  const frame = draft.of(file);
  const zoom = frame?.zoom ?? SLIDE_ZOOM_MIN;
  const picture = cut.pictureSizes?.[file];
  const box = frameOrDefault(cut.slideSize);
  const adjusting = draft.adjusting === file;
  const hint = !adjusting
    ? "Double-click the picture to adjust what shows."
    : canMove(frame, picture, box)
      ? "Drag to choose what shows. Zoom is optional."
      : "This picture was cropped before it was uploaded, so there is nothing more to show. Zoom in to move it.";
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Picture</h3>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-xs">
          <span>Zoom</span>
          <span className="tabular-nums text-muted-foreground">{zoom.toFixed(1)}x</span>
        </div>
        <Slider
          min={SLIDE_ZOOM_MIN} max={SLIDE_ZOOM_MAX} step={SLIDE_ZOOM_STEP} value={[zoom]} disabled={disabled} aria-label={`Zoom on slide ${index + 1}`}
          onValueChange={([v]) => { if (typeof v === "number") draft.set(file, parseSlideFrame({ zoom: v, x: frame?.x ?? 0.5, y: frame?.y ?? 0.5 }, picture, box), "no"); }}
          onValueCommit={() => draft.save(file)}
        />
      </div>
      <p className="text-xs text-muted-foreground" aria-live="polite">{hint}</p>
      <div className="flex flex-wrap gap-2">
        {adjusting && (
          <Button type="button" size="sm" className="min-h-9 w-fit" onClick={() => draft.adjust(null)}>
            Done
          </Button>
        )}
        {hasFrame(frame) && (
          <Button type="button" variant="outline" size="sm" className="min-h-9 w-fit" disabled={disabled} onClick={() => draft.set(file, null, "now")}>
            Reset
          </Button>
        )}
      </div>
    </section>
  );
}
