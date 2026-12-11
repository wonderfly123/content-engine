"use client";

import { useRef, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { frameCss, isFramed, parseSlideFrame, SLIDE_ZOOM_MAX, SLIDE_ZOOM_MIN, SLIDE_ZOOM_STEP, type SlideFrame } from "@/lib/reels/slide-frame";
import type { ReelCutView } from "@/lib/reels/stores/types";
import type { SlideFrameDraft } from "./use-slide-frame";

/** The style that shows a framed clean picture inside a box of the slide's shape; undefined when it is not zoomed (the plain picture). */
export const framedImageStyle = (frame: SlideFrame | null, size: ReelCutView["slideSize"]): CSSProperties | undefined => (isFramed(frame) ? { position: "absolute", maxWidth: "none", ...frameCss(frame, size) } : undefined);

/**
 * Over the picture on show, under its text: while it is zoomed in, dragging the picture moves what shows. The picture
 * follows the pointer (so the centre moves the other way) and stops at its edges; the frame saves when the drag ends.
 */
export function FrameDragLayer({ file, draft }: { file: string; draft: SlideFrameDraft }) {
  const frame = draft.of(file);
  const drag = useRef<{ x: number; y: number; w: number; h: number; from: SlideFrame; moved: boolean } | null>(null);
  if (!isFramed(frame)) return null;
  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d?.moved) draft.save(file);
  };
  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 cursor-grab touch-none active:cursor-grabbing"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const box = e.currentTarget.getBoundingClientRect();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, w: box.width, h: box.height, from: frame, moved: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.w === 0 || d.h === 0) return;
        d.moved = true;
        draft.set(file, parseSlideFrame({ zoom: d.from.zoom, x: d.from.x - (e.clientX - d.x) / (d.w * d.from.zoom), y: d.from.y - (e.clientY - d.y) / (d.h * d.from.zoom) }), "no");
      }}
      onPointerUp={end}
      onPointerCancel={end}
    />
  );
}

/** The side panel for the slide on show: how far it is zoomed in, and a way back to the whole picture. */
export function SlideFramePanel({ file, index, draft, disabled }: { file: string; index: number; draft: SlideFrameDraft; disabled?: boolean }) {
  const frame = draft.of(file);
  const zoom = frame?.zoom ?? SLIDE_ZOOM_MIN;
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
          onValueChange={([v]) => { if (typeof v === "number") draft.set(file, parseSlideFrame({ zoom: v, x: frame?.x ?? 0.5, y: frame?.y ?? 0.5 }), "no"); }}
          onValueCommit={() => draft.save(file)}
        />
      </div>
      {isFramed(frame) && (
        <>
          <Button type="button" variant="outline" size="sm" className="min-h-9 w-fit" disabled={disabled} onClick={() => draft.set(file, null, "now")}>
            Reset
          </Button>
          <p className="text-xs text-muted-foreground">Drag the picture to choose which part shows. Accept puts the zoom on the picture.</p>
        </>
      )}
    </section>
  );
}
