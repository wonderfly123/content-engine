"use client";

import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { moveItem } from "@/lib/reels/slide-order";
import { slideAlt, slideUrl, stepSlide } from "./picture-logic";

/**
 * A carousel's pictures in a fixed 4:5 frame (nothing cropped), with previous / next, "2 / 5" and thumbnails. A single picture shows no pager.
 * With `onReorder` (and more than one picture) the thumbnails can be dragged into a new order, or moved with Alt/Option + Left/Right;
 * the new order shows at once and goes back if `onReorder` rejects. The picture on show stays the same picture after a move.
 */
export function SlideViewer({ cut, onReorder }: { cut: ReelCutView; onReorder?: (order: string[]) => Promise<void> }) {
  // The order shown: the cut's own, or the one just chosen while it saves (dropped once the cut itself changes).
  const [chosen, setChosen] = useState<string[] | null>(null);
  const serverOrder = cut.slides.join("|");
  useEffect(() => setChosen(null), [serverOrder]);
  const slides = chosen ?? cut.slides;
  const total = slides.length;
  const [shown, setShown] = useState<string | null>(null);
  const at = Math.max(slides.indexOf(shown ?? slides[0]), 0);
  const go = (delta: number) => setShown(slides[stepSlide(at, delta, total)] ?? null);
  const pager = total > 1;
  const canReorder = pager && Boolean(onReorder);
  const [saving, setSaving] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<number | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const refocus = useRef<string | null>(null);

  const reorder = async (from: number, to: number) => {
    if (!onReorder || saving || from === to) return;
    const order = moveItem(slides, from, to);
    setChosen(order);
    setSaving(true);
    try {
      await onReorder(order);
    } catch {
      setChosen(null);
    } finally {
      setSaving(false);
    }
  };

  // A moved thumbnail keeps keyboard focus (the browser can drop it when the element changes place).
  useEffect(() => {
    if (!refocus.current) return;
    strip.current?.querySelector<HTMLElement>(`[data-file="${refocus.current}"]`)?.focus();
    refocus.current = null;
  });

  const onThumbKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (!canReorder || !e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const to = i + (e.key === "ArrowLeft" ? -1 : 1);
    if (to < 0 || to >= total) return;
    refocus.current = slides[i];
    void reorder(i, to);
  };
  const onThumbDragOver = (e: DragEvent<HTMLButtonElement>, i: number) => {
    if (!dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const box = e.currentTarget.getBoundingClientRect();
    setDrop(e.clientX < box.left + box.width / 2 ? i : i + 1);
  };
  const endDrag = () => { setDragging(null); setDrop(null); };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    const from = dragging === null ? -1 : slides.indexOf(dragging);
    const at = drop;
    endDrag();
    if (from < 0 || at === null) return;
    void reorder(from, at > from ? at - 1 : at);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!pager) return;
    if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
    if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
  };

  return (
    <div className="flex flex-col gap-2">
      <div
        tabIndex={pager ? 0 : undefined}
        onKeyDown={onKeyDown}
        role="group"
        aria-roledescription={pager ? "carousel" : undefined}
        aria-label={pager ? `${cut.title}: slide ${at + 1} of ${total}` : cut.title}
        className="relative aspect-[4/5] w-full overflow-hidden rounded-md bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {slides.map((file, i) => (
          // Every slide is in the page so the frame never changes size; only the current one is visible.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={file}
            src={slideUrl(cut, file)}
            alt={slideAlt(i, total, cut.title)}
            loading={i === at ? "eager" : "lazy"}
            draggable={false}
            className={`absolute inset-0 h-full w-full object-contain ${i === at ? "" : "hidden"}`}
          />
        ))}
      </div>
      {pager && (
        <>
          <div className="flex items-center justify-between gap-2">
            <Button type="button" variant="outline" size="icon" className="h-10 w-10" onClick={() => go(-1)} disabled={at === 0} aria-label="Previous slide">
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </Button>
            <span className="text-sm tabular-nums text-muted-foreground" aria-live="polite">{at + 1} / {total}</span>
            <Button type="button" variant="outline" size="icon" className="h-10 w-10" onClick={() => go(1)} disabled={at === total - 1} aria-label="Next slide">
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
          <div
            ref={strip}
            className="flex gap-1.5 overflow-x-auto pb-1"
            role="group"
            aria-label="Slides"
            aria-describedby={canReorder ? `slide-reorder-hint-${cut.ref}` : undefined}
            onDragOver={canReorder ? (e) => { if (dragging) e.preventDefault(); } : undefined}
            onDrop={canReorder ? onDrop : undefined}
          >
            {slides.map((file, i) => (
              <button
                key={file}
                data-file={file}
                type="button"
                draggable={canReorder && !saving}
                onClick={() => setShown(file)}
                onKeyDown={(e) => onThumbKeyDown(e, i)}
                onDragStart={canReorder ? (e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", file); setDragging(file); } : undefined}
                onDragOver={canReorder ? (e) => onThumbDragOver(e, i) : undefined}
                onDragEnd={canReorder ? endDrag : undefined}
                aria-label={`Show slide ${i + 1} of ${total}`}
                aria-current={i === at ? "true" : undefined}
                className={`relative aspect-[4/5] h-14 shrink-0 overflow-hidden rounded bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${i === at ? "ring-2 ring-primary" : "opacity-70 hover:opacity-100"} ${canReorder ? "cursor-grab active:cursor-grabbing" : ""} ${dragging === file ? "opacity-30" : ""} ${drop === i && dragging ? "before:absolute before:inset-y-0 before:left-0 before:z-10 before:w-1 before:bg-primary" : ""} ${drop === i + 1 && i === total - 1 && dragging ? "after:absolute after:inset-y-0 after:right-0 after:z-10 after:w-1 after:bg-primary" : ""}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={slideUrl(cut, file)} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
              </button>
            ))}
          </div>
          {canReorder && (
            <p id={`slide-reorder-hint-${cut.ref}`} className="text-xs text-muted-foreground">
              Drag to reorder<span className="sr-only">. With a picture focused, Alt or Option plus Left or Right arrow moves it.</span>
            </p>
          )}
        </>
      )}
    </div>
  );
}
