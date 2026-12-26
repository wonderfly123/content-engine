"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";

export interface MoreComments {
  hasMore: boolean;
  /** Any fetch of the list is running, a refresh included. */
  busy: boolean;
  loading: boolean;
  failed: boolean;
  load: () => void;
}

/** At the end of the list: fetches the older comments as it comes into view. */
export function LoadMore({ hasMore, busy, loading, failed, load }: MoreComments) {
  const mark = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = mark.current;
    if (!el || !hasMore || busy || failed) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && load());
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, busy, failed, load]);

  if (!hasMore) return null;
  return (
    <div className="relative">
      {/* Reaches up from the end, so loading starts a little before the reader gets there. */}
      <div ref={mark} aria-hidden className="pointer-events-none absolute bottom-0 h-96 w-px" />
      {failed ? (
        <div className="flex items-center gap-2">
          <p className="text-sm text-muted-foreground">Couldn&apos;t load more comments.</p>
          <Button size="sm" variant="outline" onClick={load}>
            Try again
          </Button>
        </div>
      ) : (
        <p className="py-1 text-center text-sm text-muted-foreground">{loading ? "Loading more…" : ""}</p>
      )}
    </div>
  );
}
