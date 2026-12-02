"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { subDays } from "date-fns";
import { ChevronRight } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { ReelCutView } from "@/lib/reels/store";
import { buildPipeline, type PipelineColumn, type PipelinePost } from "@/lib/organic/pipeline";
import { useChatsEnabled } from "@/lib/stores/brand-store";

const MAX_CARDS = 6;

/** Reels come from local review files that only the admin can read; any failure means "not available here", not "empty". */
async function fetchCuts(brandSlug: string): Promise<ReelCutView[] | null> {
  const res = await fetch(`/api/reels?brand=${encodeURIComponent(brandSlug)}`, { cache: "no-store" });
  if (!res.ok) return null;
  return ((await res.json()) as { cuts: ReelCutView[] }).cuts;
}

async function fetchPosts(brandId: string): Promise<PipelinePost[] | null> {
  const get = async (extra: Record<string, string>) => {
    const params = new URLSearchParams({ brandId, limit: "50", ...extra });
    const res = await fetch(`/api/posts?${params.toString()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return ((await res.json()) as { data: { posts: PipelinePost[] } | null }).data?.posts ?? [];
  };
  try {
    const [upcoming, published] = await Promise.all([
      get({ status: "queued,publishing,failed" }),
      get({ status: "published", from: subDays(new Date(), 30).toISOString() }),
    ]);
    return [...upcoming, ...published];
  } catch {
    return null;
  }
}

function Column({ col }: { col: PipelineColumn }) {
  const shown = col.cards.slice(0, MAX_CARDS);
  const more = col.cards.length - shown.length;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Link href={col.href} className="group flex items-center justify-between text-xs text-muted-foreground hover:text-foreground">
        <span className="font-medium group-hover:underline">{col.label}</span>
        <span className="flex items-center gap-1 tabular-nums">
          {col.available ? col.cards.length : "-"}
          <ChevronRight className="h-3 w-3" aria-hidden="true" />
        </span>
      </Link>
      {!col.available ? (
        <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">Not available on this machine.</p>
      ) : shown.length === 0 ? (
        <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">{col.hint}: nothing here.</p>
      ) : (
        shown.map((c) => (
          <Link
            key={c.id}
            href={c.href}
            className={cn(
              "block rounded-lg border bg-card p-2 text-xs hover:bg-accent",
              c.tone === "danger" && "border-destructive/50",
            )}
          >
            <b className="mb-0.5 block truncate text-[12.5px]">{c.title}</b>
            <span className="block truncate text-muted-foreground">{c.detail}</span>
          </Link>
        ))
      )}
      {more > 0 && (
        <Link href={col.href} className="text-xs text-muted-foreground hover:text-foreground hover:underline">
          +{more} more
        </Link>
      )}
    </div>
  );
}

/** Stage columns for the brand: reels in review, then scheduled and published posts. */
export function PipelineBoard({ brandId, brandSlug }: { brandId: string; brandSlug: string }) {
  // With Chats off for the brand, the two review columns (Review and edit, Final review) are left out:
  // they are the way into the editor's cuts. Scheduled and Published stay.
  const chatsOn = useChatsEnabled();
  const cutsQ = useQuery({
    queryKey: ["organic-reels", brandSlug],
    queryFn: () => fetchCuts(brandSlug),
    refetchInterval: 30_000,
    enabled: chatsOn,
  });
  const postsQ = useQuery({
    queryKey: ["organic-posts", brandId],
    queryFn: () => fetchPosts(brandId),
    refetchInterval: 60_000,
  });

  const cols = chatsOn ? 4 : 2;
  const gridClass = cn("grid grid-cols-1 gap-3", chatsOn ? "md:grid-cols-4" : "md:grid-cols-2");
  if ((chatsOn && cutsQ.isLoading) || postsQ.isLoading) {
    return (
      <div className={gridClass}>
        {Array.from({ length: cols }).map((_, i) => (
          <Skeleton key={i} className="h-24 w-full" />
        ))}
      </div>
    );
  }
  const columns = buildPipeline(cutsQ.data ?? null, postsQ.data ?? null).filter((c) => chatsOn || (c.key !== "review" && c.key !== "final"));
  return (
    <div className={gridClass}>
      {columns.map((col) => (
        <Column key={col.key} col={col} />
      ))}
    </div>
  );
}
