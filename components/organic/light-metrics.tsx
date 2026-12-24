"use client";

import Image from "next/image";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowRight, ArrowUp } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { HoverTip } from "@/components/ui/hover-tip";
import { VideoFrame } from "@/components/analytics/video-frame";
import { PeriodFilter, useSavedPeriod } from "@/components/organic/period-filter";
import { serializeFilters } from "@/lib/analytics/filters";
import {
  comparisonLabel,
  DEFAULT_PERIOD,
  lightMetrics,
  topPost,
  type LightCurrent,
  type LightPrevious,
  type Period,
  type TopPostCandidate,
  type Trend,
} from "@/lib/organic/light-metrics";

interface Topline {
  current: LightCurrent;
  previous?: LightPrevious | null;
}

/** The period as the query string /analytics and its routes read ("" for the default 30 days). */
const periodQuery = ({ range, from, to }: Period) =>
  serializeFilters({ channels: [], formats: [], icpId: null, dateRange: range, from, to }).toString();

async function fetchData<T>(path: string, params: URLSearchParams): Promise<T | null> {
  const res = await fetch(`${path}?${params.toString()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { data: T | null }).data;
}

const TREND_COLOR: Record<Trend["direction"], string> = {
  up: "text-emerald-600 dark:text-emerald-400",
  down: "text-rose-600 dark:text-rose-400",
  flat: "text-muted-foreground",
};

function TrendLine({ trend }: { trend: Trend }) {
  const Icon = trend.direction === "up" ? ArrowUp : trend.direction === "down" ? ArrowDown : null;
  return (
    <div className={`flex items-center gap-0.5 whitespace-nowrap text-[11px] ${TREND_COLOR[trend.direction]}`}>
      {Icon && <Icon className="h-3 w-3" aria-label={trend.direction === "up" ? "Up" : "Down"} />}
      {trend.text}
    </div>
  );
}

/** A few plain numbers for the chosen period, from the same source as /analytics. */
export function LightMetrics({ brandId }: { brandId: string }) {
  const [saved, setPeriod] = useSavedPeriod(brandId);
  const period = saved ?? DEFAULT_PERIOD;
  const query = periodQuery(period);
  const params = (extra: Record<string, string> = {}) => new URLSearchParams([...new URLSearchParams(query), ...Object.entries({ brandId, ...extra })]);

  const topline = useQuery({
    queryKey: ["organic-topline", brandId, query],
    queryFn: () => fetchData<Topline>("/api/analytics/topline", params({ compare: "1" })),
    enabled: saved !== null,
    retry: 1,
  });
  const posts = useQuery({
    queryKey: ["organic-top-post", brandId, query],
    queryFn: () => fetchData<{ posts: TopPostCandidate[] }>("/api/analytics/posts", params()),
    enabled: saved !== null,
    retry: 1,
  });

  const tiles = lightMetrics(topline.data?.current, topline.data?.previous, comparisonLabel(period));
  const top = topPost(posts.data?.posts);
  const loading = saved === null || topline.isLoading;

  return (
    <section aria-label="Organic metrics" className="flex items-center gap-4 overflow-x-auto rounded-lg border bg-card px-3 py-2">
      <PeriodFilter period={saved} onChange={setPeriod} />
      {loading ? (
        Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="min-w-[96px] flex-1">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="mt-1 h-5 w-12" />
          </div>
        ))
      ) : tiles.length === 0 && !top ? (
        <p className="text-sm text-muted-foreground">
          {topline.isError ? "Couldn't load the numbers." : "No numbers yet. They appear once this brand's Instagram or Facebook is connected and has posts."}
        </p>
      ) : (
        <>
          {tiles.map((t) => (
            <HoverTip key={t.label} content={t.hover}>
              <div className="min-w-[96px] flex-1">
                <div className="whitespace-nowrap text-[11px] text-muted-foreground">{t.label}</div>
                <div className="text-lg font-semibold leading-tight tabular-nums">{t.value}</div>
                {t.note && <div className="whitespace-nowrap text-[11px] text-muted-foreground">{t.note}</div>}
                {t.trend && <TrendLine trend={t.trend} />}
              </div>
            </HoverTip>
          ))}
          {posts.isLoading ? (
            <Skeleton className="h-9 w-40 shrink-0" />
          ) : (
            top && (
              <Link href={`/analytics/post/${top.postId}`} className="flex min-w-[160px] max-w-[240px] flex-1 items-center gap-2 rounded-md hover:bg-accent">
                {top.thumbnailUrl ? (
                  <Image src={top.thumbnailUrl} alt="" width={20} height={36} unoptimized className="h-9 w-5 shrink-0 rounded object-cover" />
                ) : top.videoUrl ? (
                  <VideoFrame src={top.videoUrl} className="h-9 w-5 shrink-0 rounded object-cover" />
                ) : (
                  <span className="h-9 w-5 shrink-0 rounded bg-muted" />
                )}
                <span className="min-w-0">
                  <span className="block whitespace-nowrap text-[11px] text-muted-foreground">Top post</span>
                  <span className="block truncate text-sm font-medium leading-tight">{top.title}</span>
                  <span className="block whitespace-nowrap text-[11px] tabular-nums text-muted-foreground">{(top.views ?? 0).toLocaleString()} views</span>
                </span>
              </Link>
            )
          )}
        </>
      )}
      <Link href={query ? `/analytics?${query}` : "/analytics"} className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground hover:text-foreground hover:underline">
        See all analytics <ArrowRight className="h-3 w-3" aria-hidden="true" />
      </Link>
    </section>
  );
}
