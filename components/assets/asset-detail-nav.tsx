"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { neighbours, readAssetNav, type AssetNav } from "./asset-nav";

/**
 * Back to the filtered library, plus previous/next within the list the grid had loaded.
 * Left/Right arrows move (not while typing in a field); Escape goes back.
 */
export function AssetDetailNav({ currentId }: { currentId: string }) {
  const router = useRouter();
  const [nav, setNav] = useState<AssetNav | null>(null);

  useEffect(() => {
    setNav(readAssetNav());
  }, [currentId]);

  const around = neighbours(nav, currentId);
  const back = nav?.query ? `/assets?${nav.query}` : "/assets";

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft" && around?.prev) router.push(`/assets/${around.prev}`);
      else if (e.key === "ArrowRight" && around?.next) router.push(`/assets/${around.next}`);
      else if (e.key === "Escape") router.push(back);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [around?.prev, around?.next, back, router]);

  return (
    <div className="flex items-center justify-between gap-3">
      <Link href={back} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Back to library
      </Link>
      {around && (
        <div className="flex items-center gap-1">
          <Button asChild={Boolean(around.prev)} variant="outline" size="icon" disabled={!around.prev} aria-label="Previous asset">
            {around.prev ? (
              <Link href={`/assets/${around.prev}`} aria-label="Previous asset">
                <ChevronLeft className="h-4 w-4" aria-hidden />
              </Link>
            ) : (
              <ChevronLeft className="h-4 w-4" aria-hidden />
            )}
          </Button>
          <span className="min-w-16 text-center text-sm tabular-nums text-muted-foreground" aria-live="polite">
            {around.index + 1} / {around.total}
            {nav?.hasMore ? "+" : ""}
          </span>
          <Button asChild={Boolean(around.next)} variant="outline" size="icon" disabled={!around.next} aria-label="Next asset">
            {around.next ? (
              <Link href={`/assets/${around.next}`} aria-label="Next asset">
                <ChevronRight className="h-4 w-4" aria-hidden />
              </Link>
            ) : (
              <ChevronRight className="h-4 w-4" aria-hidden />
            )}
          </Button>
        </div>
      )}
    </div>
  );
}
