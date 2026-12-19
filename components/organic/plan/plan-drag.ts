"use client";

import { useSyncExternalStore } from "react";

/**
 * The cut being dragged on the Plan page. dataTransfer can't be read during dragover, so the ghost in the landing
 * slot and the dimmed source read it from here. Set on dragstart (by the strip and the timeline tiles), cleared on
 * dragend and on drop (a tile that moves or leaves the strip may be gone before dragend fires).
 */
let current: string | null = null;
let pending: ReturnType<typeof setTimeout> | null = null;
let preview: HTMLElement | null = null;
let snapshot: DragSnapshot | null = null;

/** The source tile's cover, kept for the life of a drag so the ghost can show it at once: a copy of its canvas, or its img src. */
export type DragSnapshot = { canvas: HTMLCanvasElement } | { src: string };

/** The dragged cover as it was drawn, or null (the ghost then loads the cover itself). */
export const dragSnapshot = (): DragSnapshot | null => snapshot;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Tile width inside a 4rem day column (less the cell padding) and its 3:4 height, in px. */
const TILE_W = 56;
const TILE_H = 75;

function dropPreview() {
  preview?.remove();
  preview = null;
}

/** Makes the drag image just the cover at timeline-tile size, centred on the cursor. Falls back to the browser's own. */
function setTileImage(e: React.DragEvent) {
  dropPreview();
  snapshot = null;
  try {
    const root = e.currentTarget as HTMLElement;
    // A cover is a canvas, a picture, or (until its frame is taken) a live video.
    const media = [...root.querySelectorAll("canvas, img, video")].find((m) => (m as HTMLElement).offsetWidth > 0) as HTMLCanvasElement | HTMLImageElement | HTMLVideoElement | undefined;
    if (!media) return;
    /** A canvas or video as a new canvas holding the same frame (null for a video with no frame yet). */
    const still = (): HTMLCanvasElement | null => {
      if (media instanceof HTMLImageElement) return null;
      const w = media instanceof HTMLVideoElement ? media.videoWidth : media.width;
      const h = media instanceof HTMLVideoElement ? media.videoHeight : media.height;
      if (!w || !h) return null;
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.getContext("2d")?.drawImage(media, 0, 0, w, h);
      return c;
    };
    try {
      if (media instanceof HTMLImageElement) {
        if (media.currentSrc || media.src) snapshot = { src: media.currentSrc || media.src };
      } else {
        const keep = still();
        if (keep) snapshot = { canvas: keep };
      }
    } catch {
      snapshot = null;
    }
    const box = document.createElement("div");
    box.style.cssText = `position:fixed;top:-1000px;left:0;width:${TILE_W}px;height:${TILE_H}px;overflow:hidden;border-radius:6px;background:#000;pointer-events:none`;
    const copy: HTMLElement | null = media instanceof HTMLImageElement ? (media.cloneNode(true) as HTMLElement) : still();
    if (!copy) return; // the default drag image stays
    copy.style.cssText = "display:block;width:100%;height:100%;object-fit:cover";
    box.appendChild(copy);
    document.body.appendChild(box);
    preview = box;
    e.dataTransfer.setDragImage(box, TILE_W / 2, TILE_H / 2);
  } catch {
    dropPreview(); // the default drag image stays
  }
}

/** Call from a dragstart handler: shrinks the drag image and shares the dragged cut's ref. */
export function beginPlanDrag(e: React.DragEvent, ref: string) {
  setTileImage(e);
  // Deferred a tick so the source dims after the browser has taken its drag snapshot.
  if (pending) clearTimeout(pending);
  pending = setTimeout(() => { pending = null; current = ref; emit(); }, 0);
}

/** Call on dragend and on drop. */
export function endPlanDrag() {
  if (pending) { clearTimeout(pending); pending = null; }
  dropPreview();
  snapshot = null;
  if (current !== null) { current = null; emit(); }
}

/** The ref being dragged, or null. */
export function useDraggedRef(): string | null {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => current, () => null);
}
