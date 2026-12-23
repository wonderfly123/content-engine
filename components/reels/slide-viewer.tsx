"use client";

import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { moveItem } from "@/lib/reels/slide-order";
import { isPictureStory } from "@/lib/reels/slide-frame";
import { slideAlt, slideAspect, slideUrl, stepSlide } from "./picture-logic";
import { adjustImageStyle, FrameDragLayer, framedImageStyle } from "./slide-frame-panel";
import type { SlideFrameDraft } from "./use-slide-frame";
import type { SlidePictures } from "./use-slide-pictures";

interface SlideViewerProps {
  cut: ReelCutView;
  onReorder?: (order: string[]) => Promise<void>;
  /** Show the slides without their text (the text is drawn over them by `overlay` instead). */
  clean?: boolean;
  /** Drawn over the slide on show: the frame is `position: relative` with `containerType: inline-size`. */
  overlay?: (file: string) => ReactNode;
  /** Told which slide is on show, when it changes. */
  onCurrent?: (file: string) => void;
  /** Adding, replacing and removing pictures (Review and edit): an × on each thumbnail, picture files dropped on a thumbnail replace it, on the strip add them. */
  pictures?: SlidePictures;
  /** Each slide's frame (Review and edit, with `clean`): the clean picture is drawn framed; unless `frameLocked`, dragging moves it and a double-click adjusts it. Burned copies already have it. */
  frame?: SlideFrameDraft;
  frameLocked?: boolean;
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

/**
 * A carousel's pictures in a fixed frame of the post's shape (4:5 unless the cut says otherwise; a whole picture shows only the part that posts), with previous / next, "2 / 5" and thumbnails. A single picture shows no pager.
 * With `onReorder` (and more than one picture) the thumbnails can be dragged into a new order, or moved with Alt/Option + Left/Right;
 * the new order shows at once and goes back if `onReorder` rejects. The picture on show stays the same picture after a move.
 */
export function SlideViewer({ cut, onReorder, clean = false, overlay, onCurrent, pictures, frame, frameLocked = false }: SlideViewerProps) {
  // The order shown: the cut's own, or the one just chosen while it saves (dropped once the cut itself changes).
  const [chosen, setChosen] = useState<string[] | null>(null);
  const serverOrder = cut.slides.join("|");
  useEffect(() => setChosen(null), [serverOrder]);
  const slides = (chosen ?? cut.slides).filter((f) => !pictures?.hidden.includes(f));
  const total = slides.length;
  const [shown, setShown] = useState<string | null>(null);
  const at = Math.max(slides.indexOf(shown ?? slides[0]), 0);
  const go = (delta: number) => setShown(slides[stepSlide(at, delta, total)] ?? null);
  const current = slides[at];
  useEffect(() => { if (current) onCurrent?.(current); }, [current, onCurrent]);
  const pager = total > 1;
  const canReorder = pager && Boolean(onReorder);
  const canChange = Boolean(pictures?.enabled);
  // New pictures on their way: added ones as tiles at the end, replacements over their slide.
  const preparing = cut.preparing ?? [];
  const pendingAdds = [
    ...preparing.filter((p) => p.action === "add").map((p) => ({ key: p.id, url: pictures?.previews[p.id] ?? null })),
    ...(pictures?.sending ?? []).filter((t) => t.target.action === "add").map((t) => ({ key: t.key, url: t.url })),
  ];
  const replacing = (file: string): { url: string | null } | null => {
    const p = preparing.find((x) => x.action === "replace" && x.file === file);
    if (p) return { url: pictures?.previews[p.id] ?? null };
    const t = pictures?.sending.find((x) => x.target.action === "replace" && x.target.file === file);
    return t ? { url: t.url } : null;
  };
  // A burned copy is already framed (it fills the post's frame); a clean picture is drawn with its frame, so a whole
  // picture of another shape shows only what will post. Review and edit draws the frames being edited.
  const burned = (file: string) => !clean && Boolean(cut.burnedSlides?.includes(file));
  const framedOf = (file: string) => (burned(file) ? null : clean ? (frame ? frame.of(file) : null) : cut.slideFrame[file] ?? null);
  const sizeOf = (file: string) => (burned(file) ? null : cut.pictureSizes?.[file] ?? null);
  const styleOf = (file: string) => framedImageStyle(framedOf(file), sizeOf(file), cut.slideSize);
  // The slide being adjusted: its whole picture shows contained in the box, the text is hidden.
  const canFrame = Boolean(frame && clean && !frameLocked && current && !replacing(current));
  const adjusting = canFrame && frame?.adjusting === current ? current : null;
  // Leaving the slide (or the frame becoming locked) stops adjusting it.
  useEffect(() => {
    if (frame?.adjusting && (frame.adjusting !== current || !canFrame)) frame.adjust(null);
  }, [frame, current, canFrame]);
  // The small pictures are 4:5 boxes: the same crop fits them only for 4:5 slides.
  const thumbsFramed = Math.abs(slideAspect(cut) - 0.8) < 0.005;
  const story = isPictureStory(cut);
  const showStrip = pager || pendingAdds.length > 0 || canChange;
  const [fileOver, setFileOver] = useState<string | null>(null);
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
    if (canChange && !dragging && hasFiles(e)) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      setFileOver(slides[i]);
      return;
    }
    if (!dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const box = e.currentTarget.getBoundingClientRect();
    setDrop(e.clientX < box.left + box.width / 2 ? i : i + 1);
  };
  const endDrag = () => { setDragging(null); setDrop(null); };
  const onThumbDrop = (e: DragEvent<HTMLButtonElement>, file: string) => {
    if (!canChange || !hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setFileOver(null);
    const [first] = Array.from(e.dataTransfer.files);
    if (first) pictures!.replaceWithFile(file, first);
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    if (hasFiles(e)) {
      setFileOver(null);
      if (canChange) pictures!.addFiles(Array.from(e.dataTransfer.files));
      return;
    }
    const from = dragging === null ? -1 : slides.indexOf(dragging);
    const at = drop;
    endDrag();
    if (from < 0 || at === null) return;
    void reorder(from, at > from ? at - 1 : at);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Only the frame itself: arrow keys on the text over a slide move the text.
    if (!pager || e.target !== e.currentTarget) return;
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
        className="relative w-full overflow-hidden rounded-md bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        // A Story is tall: keep it on screen, as for a video.
        style={{ aspectRatio: String(slideAspect(cut)), containerType: "inline-size", ...(story ? { maxWidth: "calc(70dvh * 9 / 16)", marginInline: "auto" } : {}) }}
      >
        {slides.map((file, i) => (
          // Every slide is in the page so the frame never changes size; only the current one is visible.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={file}
            src={slideUrl(cut, file, clean)}
            alt={slideAlt(i, total, cut.title)}
            loading={i === at ? "eager" : "lazy"}
            draggable={false}
            className={`${file === adjusting || styleOf(file) ? "object-fill" : "absolute inset-0 h-full w-full object-contain"} ${i === at ? "" : "hidden"}`}
            style={file === adjusting ? adjustImageStyle(framedOf(file), sizeOf(file), cut.slideSize) : styleOf(file)}
          />
        ))}
        {canFrame && frame && current ? <FrameDragLayer file={current} index={at} draft={frame} picture={sizeOf(current)} post={cut.slideSize} /> : null}
        {overlay && current && !adjusting ? overlay(current) : null}
        {current && replacing(current) && <Pending url={replacing(current)!.url} label="Getting the new picture ready" />}
      </div>
      {pager && (
        <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="outline" size="icon" className="h-10 w-10" onClick={() => go(-1)} disabled={at === 0} aria-label="Previous slide">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </Button>
          <span className="text-sm tabular-nums text-muted-foreground" aria-live="polite">{at + 1} / {total}</span>
          <Button type="button" variant="outline" size="icon" className="h-10 w-10" onClick={() => go(1)} disabled={at === total - 1} aria-label="Next slide">
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      )}
      {showStrip && (
        <>
          <div
            ref={strip}
            className={`flex gap-1.5 overflow-x-auto pb-1 pt-1.5 ${fileOver === "" ? "rounded outline-dashed outline-2 outline-primary" : ""}`}
            role="group"
            aria-label="Slides"
            aria-describedby={canReorder ? `slide-reorder-hint-${cut.ref}` : undefined}
            onDragOver={canReorder || canChange ? (e) => {
              if (dragging) e.preventDefault();
              else if (canChange && hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setFileOver(""); }
            } : undefined}
            onDragLeave={canChange ? () => setFileOver(null) : undefined}
            onDrop={canReorder || canChange ? onDrop : undefined}
          >
            {slides.map((file, i) => (
              <div key={file} className="relative shrink-0">
                <button
                  data-file={file}
                  type="button"
                  draggable={canReorder && !saving}
                  onClick={() => setShown(file)}
                  onKeyDown={(e) => onThumbKeyDown(e, i)}
                  onDragStart={canReorder ? (e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", file); setDragging(file); } : undefined}
                  onDragOver={canReorder || canChange ? (e) => onThumbDragOver(e, i) : undefined}
                  onDragLeave={canChange ? () => setFileOver(null) : undefined}
                  onDrop={canChange ? (e) => onThumbDrop(e, file) : undefined}
                  onDragEnd={canReorder ? endDrag : undefined}
                  aria-label={`Show slide ${i + 1} of ${total}`}
                  aria-current={i === at ? "true" : undefined}
                  className={`relative block ${story ? "aspect-[9/16]" : "aspect-[4/5]"} h-14 overflow-hidden rounded bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${i === at ? "ring-2 ring-primary" : "opacity-70 hover:opacity-100"} ${fileOver === file ? "ring-2 ring-primary opacity-100" : ""} ${canReorder ? "cursor-grab active:cursor-grabbing" : ""} ${dragging === file ? "opacity-30" : ""} ${drop === i && dragging ? "before:absolute before:inset-y-0 before:left-0 before:z-10 before:w-1 before:bg-primary" : ""} ${drop === i + 1 && i === total - 1 && dragging ? "after:absolute after:inset-y-0 after:right-0 after:z-10 after:w-1 after:bg-primary" : ""}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={slideUrl(cut, file, clean)} alt="" loading="lazy" draggable={false}
                    className={(thumbsFramed || story) && styleOf(file) ? "object-fill" : "h-full w-full object-cover"}
                    style={thumbsFramed || story ? styleOf(file) : undefined}
                  />
                  {replacing(file) && <Pending url={replacing(file)!.url} label={`Getting a new picture ready for slide ${i + 1}`} small />}
                </button>
                {canChange && total > 1 && !replacing(file) && (
                  <button
                    type="button"
                    onClick={() => pictures!.remove(file)}
                    aria-label={`Remove slide ${i + 1}`}
                    className="absolute -right-1.5 -top-1.5 z-20 flex h-5 w-5 items-center justify-center rounded-full border bg-background text-foreground shadow-sm hover:bg-destructive hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
            {pendingAdds.map((p) => (
              <div key={p.key} className="relative aspect-[4/5] h-14 shrink-0 overflow-hidden rounded bg-muted">
                <Pending url={p.url} label="Getting a new picture ready" small />
              </div>
            ))}
          </div>
          {canReorder && (
            <p id={`slide-reorder-hint-${cut.ref}`} className="text-xs text-muted-foreground">
              Drag to reorder{canChange ? ". Drop a picture file on a slide to replace it" : ""}<span className="sr-only">. With a picture focused, Alt or Option plus Left or Right arrow moves it.</span>
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** A new picture on its way: the browser's own copy (when it has one) under a spinner. */
function Pending({ url, label, small = false }: { url: string | null; label: string; small?: boolean }) {
  return (
    <span className="absolute inset-0 z-10 flex items-center justify-center bg-black/40" role="status" aria-label={label}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url && <img src={url} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover opacity-70" />}
      <Loader2 className={`relative animate-spin text-white ${small ? "h-4 w-4" : "h-8 w-8"}`} aria-hidden="true" />
    </span>
  );
}
