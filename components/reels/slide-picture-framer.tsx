"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { dragFocus, overflow } from "./slide-picture-logic";
import type { FramingItem } from "./use-slide-pictures";

const CENTRE = { x: 0.5, y: 0.5 };

/**
 * The framing step for a new picture: it is shown in the carousel's own frame, filling it as the slide will, and the
 * reviewer drags it to choose what shows (the centre unless moved). The arrow keys move it too. The whole picture is
 * kept and this becomes the slide's first frame (lib/reels/slide-pictures.ts landPrepare). A picture the browser cannot
 * show (a HEIC outside Safari) is centred.
 */
export function SlidePictureFramer({ item, aspect, slideNumber, onConfirm, onCancel }: {
  item: FramingItem | null;
  aspect: number;
  /** The slide a replacement takes the place of (1 for the first). */
  slideNumber: number | null;
  onConfirm: (focus: { x: number; y: number }) => void;
  onCancel: () => void;
}) {
  const [focus, setFocus] = useState(CENTRE);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [broken, setBroken] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { setFocus(CENTRE); setNatural(null); setBroken(!item?.url); }, [item?.key, item?.url]);

  const over = () => {
    const box = frame.current?.getBoundingClientRect();
    return natural && box ? overflow(natural, { width: box.width, height: box.height }) : { x: 0, y: 0 };
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    last.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!last.current) return;
    const delta = { dx: e.clientX - last.current.x, dy: e.clientY - last.current.y };
    last.current = { x: e.clientX, y: e.clientY };
    setFocus((f) => dragFocus(f, delta, over()));
  };
  const onPointerUp = () => { last.current = null; };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, -0.05], ArrowDown: [0, 0.05] }[e.key];
    if (!step) return;
    e.preventDefault();
    setFocus((f) => ({ x: Math.min(1, Math.max(0, f.x + step[0])), y: Math.min(1, Math.max(0, f.y + step[1])) }));
  };

  const replacing = item?.target.action === "replace";
  return (
    <Dialog open={Boolean(item)} onOpenChange={(open) => { if (!open) onCancel(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{replacing ? `New picture for slide ${slideNumber ?? ""}`.trim() : "Add a picture"}</DialogTitle>
          <DialogDescription>{broken ? "This picture cannot be shown here, so it will be centred." : "Drag the picture to choose what shows. The whole picture is kept, so you can change this later by double-clicking it."}</DialogDescription>
        </DialogHeader>
        <div
          ref={frame}
          role="img"
          aria-label={`${item?.name ?? "Picture"} in the slide frame. Use the arrow keys to move it.`}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onKeyDown}
          className="relative w-full cursor-grab touch-none overflow-hidden rounded-md bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
          style={{ aspectRatio: String(aspect), ...(aspect < 0.8 ? { maxWidth: `calc(60dvh * ${aspect})`, marginInline: "auto" } : {}) }}
        >
          {item?.url && !broken && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={item.url}
              alt=""
              draggable={false}
              onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
              onError={() => setBroken(true)}
              className="pointer-events-none h-full w-full select-none object-cover"
              style={{ objectPosition: `${focus.x * 100}% ${focus.y * 100}%` }}
            />
          )}
          {broken && <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-muted-foreground">{item?.name}</p>}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button type="button" variant="ghost" onClick={() => setFocus(CENTRE)} disabled={broken}>Centre</Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
            <Button type="button" onClick={() => onConfirm(focus)}>{replacing ? "Replace picture" : "Add picture"}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
