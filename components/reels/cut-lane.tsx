"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { HoverTip } from "@/components/ui/hover-tip";

interface CutLaneProps<T> {
  /** The job (project) name as shown in the header and used in the grid's label. */
  title: string;
  /** The raw job name, shown as a tooltip on the header. */
  hint?: string;
  items: T[];
  itemKey: (item: T) => string;
  /** The page keeps its own tile; use <LazyVideo> inside it for the thumbnail. */
  renderItem: (item: T) => ReactNode;
}

/** One job as a wrapping grid of tiles that shows every cut: 2 across on a phone, more on wider screens. */
export function CutLane<T>({ title, hint, items, itemKey, renderItem }: CutLaneProps<T>) {
  return (
    <section className="flex flex-col gap-3">
      <HoverTip content={hint}><h2 className="text-sm font-semibold">{title} <span className="font-normal text-muted-foreground">· {items.length}</span></h2></HoverTip>
      <div role="list" aria-label={`${title} cuts`} className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">
        {items.map((item) => (
          <div key={itemKey(item)} role="listitem" className="min-w-0">
            {renderItem(item)}
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * A thumbnail video that only mounts once its tile is near the viewport. Until then it is a same-size black
 * placeholder. Once loaded it stays loaded.
 */
export function LazyVideo({ src }: { src: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (loaded || !el) return;
    const io = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) setLoaded(true); }, { rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [loaded]);

  if (!loaded) return <div ref={ref} className="aspect-[9/16] w-full rounded-md bg-black" />;
  return <video src={src} muted playsInline preload="metadata" className="aspect-[9/16] w-full rounded-md bg-black object-cover" />;
}

/** A picture piece's tile picture, in the video tile's 9:16 shape: `thumb` first, the first slide if that fails. Not cropped. */
export function LazyPicture({ thumb, fallback, alt }: { thumb: string; fallback: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={failed ? fallback : thumb} alt={alt} loading="lazy" draggable={false} onError={() => { if (!failed) setFailed(true); }} className="aspect-[9/16] w-full rounded-md bg-black object-contain" />;
}
