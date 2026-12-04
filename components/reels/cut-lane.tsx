"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { laneEdges, laneReadout, pageScrollTarget } from "@/lib/reels/lane-scroll";

interface LaneContext {
  scroller: HTMLElement | null;
  laneNear: boolean;
}
const LaneCtx = createContext<LaneContext>({ scroller: null, laneNear: true });

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface CutLaneProps<T> {
  /** The job (project) name, shown in the header and used in the scroller's label. */
  title: string;
  items: T[];
  itemKey: (item: T) => string;
  /** The page keeps its own tile; use <LazyVideo> inside it for the thumbnail. */
  renderItem: (item: T) => ReactNode;
}

/** One job as a single horizontal row of tiles: swipe, scroll, arrow keys or the header arrows. */
export function CutLane<T>({ title, items, itemKey, renderItem }: CutLaneProps<T>) {
  const sectionRef = useRef<HTMLElement>(null);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [laneNear, setLaneNear] = useState(false);
  const [view, setView] = useState({ first: 1, last: 1, canPrev: false, canNext: false, fits: true });
  const stepRef = useRef(0);
  const frame = useRef(0);
  const total = items.length;

  const measure = useCallback(() => {
    const el = scroller;
    if (!el) return;
    const a = el.children[0] as HTMLElement | undefined;
    const b = el.children[1] as HTMLElement | undefined;
    stepRef.current = a ? (b ? b.offsetLeft - a.offsetLeft : a.offsetWidth) : 0;
    const edges = laneEdges(el.scrollLeft, el.clientWidth, el.scrollWidth);
    const { first, last } = laneReadout(el.scrollLeft, el.clientWidth, stepRef.current, total);
    setView((v) => (v.first === first && v.last === last && v.canPrev === edges.canPrev && v.canNext === edges.canNext && v.fits === edges.fits ? v : { first, last, ...edges }));
  }, [scroller, total]);

  useEffect(() => {
    const el = scroller;
    if (!el) return;
    const onScroll = () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(measure);
    };
    measure();
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(onScroll);
    ro.observe(el);
    return () => {
      cancelAnimationFrame(frame.current);
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, [scroller, measure]);

  // Only lanes near the viewport load video at all; tiles then check their own distance inside the lane.
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setLaneNear(entry.isIntersecting), { rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const scrollToX = (left: number) => scroller?.scrollTo({ left, behavior: reducedMotion() ? "auto" : "smooth" });
  const page = (dir: 1 | -1) => {
    if (!scroller) return;
    scrollToX(pageScrollTarget(scroller.scrollLeft, scroller.clientWidth, stepRef.current, dir, scroller.scrollWidth - scroller.clientWidth));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || !scroller) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    scrollToX(scroller.scrollLeft + (e.key === "ArrowRight" ? 1 : -1) * (stepRef.current || scroller.clientWidth / 2));
  };

  return (
    <section ref={sectionRef} className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">{title} <span className="font-normal text-muted-foreground">· {total}</span></h2>
        {!view.fits && (
          <div className="flex items-center gap-2">
            <span className="text-xs tabular-nums text-muted-foreground">{view.first}–{view.last} of {total}</span>
            <Button type="button" variant="outline" size="icon" className="h-8 w-8" onClick={() => page(-1)} disabled={!view.canPrev} aria-label={`Previous ${title} cuts`}>
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button type="button" variant="outline" size="icon" className="h-8 w-8" onClick={() => page(1)} disabled={!view.canNext} aria-label={`Next ${title} cuts`}>
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
      <div className="relative">
        <div
          ref={setScroller}
          role="region"
          aria-label={`${title} cuts`}
          tabIndex={0}
          onKeyDown={onKeyDown}
          className="flex snap-x snap-mandatory gap-4 overflow-x-auto overscroll-x-contain rounded-md pb-1 outline-none [scrollbar-width:none] focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-scrollbar]:hidden"
        >
          <LaneCtx.Provider value={{ scroller, laneNear }}>
            {items.map((item) => (
              <div key={itemKey(item)} className="w-[40%] shrink-0 snap-start sm:w-[calc((100%-2rem)/3)] lg:w-[calc((100%-3rem)/4)] xl:w-[calc((100%-4rem)/5)]">
                {renderItem(item)}
              </div>
            ))}
          </LaneCtx.Provider>
        </div>
        {view.canPrev && <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-background to-transparent" />}
        {view.canNext && <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-background to-transparent" />}
      </div>
    </section>
  );
}

/**
 * A thumbnail video that only mounts once its tile is near the visible part of its lane (and the lane is near the
 * viewport). Until then it is a same-size black placeholder. Once loaded it stays loaded.
 */
export function LazyVideo({ src }: { src: string }) {
  const { scroller, laneNear } = useContext(LaneCtx);
  const ref = useRef<HTMLDivElement>(null);
  const [inLane, setInLane] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (loaded || !el || !scroller) return;
    const io = new IntersectionObserver(([entry]) => setInLane(entry.isIntersecting), { root: scroller, rootMargin: "0px 900px 0px 900px" });
    io.observe(el);
    return () => io.disconnect();
  }, [scroller, loaded]);

  useEffect(() => {
    if (inLane && laneNear) setLoaded(true);
  }, [inLane, laneNear]);

  if (!loaded) return <div ref={ref} className="aspect-[9/16] w-full rounded-md bg-black" />;
  return <video src={src} muted playsInline preload="metadata" className="aspect-[9/16] w-full rounded-md bg-black object-cover" />;
}

/** A picture piece's tile picture, in the video tile's 9:16 shape: `thumb` first, the first slide if that fails. Not cropped. */
export function LazyPicture({ thumb, fallback, alt }: { thumb: string; fallback: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={failed ? fallback : thumb} alt={alt} loading="lazy" draggable={false} onError={() => { if (!failed) setFailed(true); }} className="aspect-[9/16] w-full rounded-md bg-black object-contain" />;
}
