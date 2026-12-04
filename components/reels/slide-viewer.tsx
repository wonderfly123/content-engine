"use client";

import { useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { slideAlt, slideUrl, stepSlide } from "./picture-logic";

/** A carousel's pictures in a fixed 4:5 frame (nothing cropped), with previous / next, "2 / 5" and thumbnails. A single picture shows no pager. */
export function SlideViewer({ cut }: { cut: ReelCutView }) {
  const total = cut.slides.length;
  const [index, setIndex] = useState(0);
  const at = Math.min(index, Math.max(total - 1, 0));
  const go = (delta: number) => setIndex(stepSlide(at, delta, total));
  const pager = total > 1;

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
        {cut.slides.map((file, i) => (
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
          <div className="flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="Slides">
            {cut.slides.map((file, i) => (
              <button
                key={file}
                type="button"
                onClick={() => setIndex(i)}
                aria-label={`Show slide ${i + 1} of ${total}`}
                aria-current={i === at ? "true" : undefined}
                className={`relative aspect-[4/5] h-14 shrink-0 overflow-hidden rounded bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${i === at ? "ring-2 ring-primary" : "opacity-70 hover:opacity-100"}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={slideUrl(cut, file)} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
