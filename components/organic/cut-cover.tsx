"use client";

import { useEffect, useRef, useState } from "react";
import { Film } from "lucide-react";
import { coverPhotoUrl, isPicture, slideUrl, THUMB_NAME } from "@/components/reels/picture-logic";
import { mediaUrl } from "@/components/reels/shared";
import { cn } from "@/lib/utils";
import type { ScheduledItem } from "@/lib/instagram/grid";
import type { ReelCutView } from "@/lib/reels/stores/types";

/** True once the element has come within `margin` of the screen (it stays true). */
function useNear<T extends Element>(margin = "300px"): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (near || !el) return;
    if (typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) setNear(true); }, { rootMargin: margin });
    io.observe(el);
    return () => io.disconnect();
  }, [near, margin]);
  return [ref, near];
}

/**
 * One frame of a video, `at` seconds in, as a still. The video loads just enough to show that frame, the frame is drawn
 * onto a canvas, and the video is then let go. A browser keeps only so many videos open at once (Chrome about 75), and
 * a page of covers made of live <video> elements ran past that: the ones past the limit stayed blank. A still costs nothing.
 */
function VideoFrame({ src, at, className }: { src: string; at: number; className: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [still, setStill] = useState(false);
  const [failed, setFailed] = useState(false);
  const target = useRef(Math.max(0, at));
  const grab = (v: HTMLVideoElement) => {
    const c = canvas.current;
    if (still || !c || !v.videoWidth) return;
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    try {
      c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
      setStill(true);
    } catch {
      // Could not draw (an odd browser): the video stays and shows the frame itself.
    }
  };
  if (failed) return <span className={cn("flex items-center justify-center bg-muted text-muted-foreground", className)}><Film className="h-5 w-5" aria-hidden="true" /></span>;
  return (
    <>
      <canvas ref={canvas} className={cn(className, !still && "hidden")} aria-hidden="true" />
      {!still && (
        <video
          src={src}
          muted
          playsInline
          preload="metadata"
          className={cn(className, "pointer-events-none")}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            const t = Number.isFinite(v.duration) ? Math.min(target.current, Math.max(0, v.duration - 0.1)) : target.current;
            target.current = t;
            v.currentTime = t;
          }}
          onSeeked={(e) => grab(e.currentTarget)}
          onLoadedData={(e) => { if (Math.abs(e.currentTarget.currentTime - target.current) < 0.05) grab(e.currentTarget); }}
          onError={() => setFailed(true)}
        />
      )}
    </>
  );
}

/**
 * A cut's cover, cropped to fill its frame and loaded once it is near the screen: the cover photo, else the frame at
 * `coverAt` for a video, the small picture (or first slide) of a carousel or picture post. With no cut: the draft's
 * picture, else a film mark.
 */
export function CutCover({ cut, fallbackThumb, className }: { cut: ReelCutView | null | undefined; fallbackThumb?: string; className?: string }) {
  const [ref, near] = useNear<HTMLSpanElement>();
  const [failed, setFailed] = useState(false);
  const base = cn("block h-full w-full object-cover", className);
  let inner: React.ReactNode = null;
  if (near) {
    const photo = cut ? coverPhotoUrl(cut) : null;
    if (cut && isPicture(cut)) {
      // eslint-disable-next-line @next/next/no-img-element
      inner = <img src={failed ? slideUrl(cut, cut.slides[0] ?? "slide-01.jpg") : slideUrl(cut, THUMB_NAME)} alt="" draggable={false} onError={() => setFailed(true)} className={base} />;
    } else if (photo) {
      // eslint-disable-next-line @next/next/no-img-element
      inner = <img src={photo} alt="" draggable={false} className={base} />;
    } else if (cut) {
      inner = <VideoFrame src={mediaUrl(cut, cut.final ?? cut.preview)} at={cut.coverAt ?? 1} className={base} />;
    } else if (fallbackThumb) {
      // eslint-disable-next-line @next/next/no-img-element
      inner = <img src={fallbackThumb} alt="" draggable={false} className={base} />;
    } else {
      inner = <span className="flex h-full w-full items-center justify-center bg-muted text-muted-foreground"><Film className="h-5 w-5" aria-hidden="true" /></span>;
    }
  }
  return <span ref={ref} className="block h-full w-full bg-black">{inner}</span>;
}

/** A scheduled post's cover: its cut's (see CutCover), otherwise the picture attached to the draft. */
export function Cover({ item, fallbackThumb, className }: { item: ScheduledItem; fallbackThumb?: string; className?: string }) {
  return <CutCover cut={item.cut} fallbackThumb={fallbackThumb} className={className} />;
}
