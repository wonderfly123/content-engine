"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { ToplineMetrics } from "@/components/analytics/topline-cards";
import { lightMetrics } from "@/lib/organic/pipeline";
import { HoverTip } from "@/components/ui/hover-tip";

async function fetchTopline(brandId: string): Promise<ToplineMetrics | null> {
  const res = await fetch(`/api/analytics/topline?brandId=${encodeURIComponent(brandId)}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = (await res.json()) as { data: { current: ToplineMetrics } | null };
  return json.data?.current ?? null;
}

/** A small row of topline numbers (last 30 days) from the same source as /analytics. */
export function LightMetrics({ brandId, compact = false }: { brandId: string; compact?: boolean }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["organic-topline", brandId],
    queryFn: () => fetchTopline(brandId),
    retry: 1,
  });
  const metrics = lightMetrics(data);

  if (compact) {
    return (
      <section aria-label="Organic metrics" className="flex items-center gap-4 overflow-x-auto rounded-lg border bg-card px-3 py-2">
        {isLoading ? (
          Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="min-w-[96px] flex-1">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="mt-1 h-5 w-12" />
            </div>
          ))
        ) : metrics.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {isError ? "Couldn't load the numbers." : "No numbers yet. They appear once this brand's Instagram or Facebook is connected and has posts."}
          </p>
        ) : (
          metrics.map((m) => (
            <HoverTip key={m.label} content={m.note}><div className="min-w-[96px] flex-1">
              <div className="whitespace-nowrap text-[11px] text-muted-foreground">{m.label}</div>
              <div className="text-lg font-semibold leading-tight tabular-nums">{m.value}</div>
              {m.note && <div className="whitespace-nowrap text-[10px] text-muted-foreground">{m.note}</div>}
            </div></HoverTip>
          ))
        )}
        <Link href="/analytics" className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground hover:text-foreground hover:underline">
          See all analytics <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </Link>
      </section>
    );
  }

  return (
    <section aria-label="Organic metrics" className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Last 30 days</h3>
        <Link href="/analytics" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline">
          See all analytics <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </Link>
      </div>
      {isLoading ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Card key={i}>
              <CardHeader className="pb-2">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="mt-1 h-7 w-16" />
              </CardHeader>
            </Card>
          ))}
        </div>
      ) : metrics.length === 0 ? (
        <p className="rounded-lg border border-dashed bg-muted/30 p-4 text-sm text-muted-foreground">
          {isError ? "Couldn't load the numbers." : "No numbers yet. They appear once this brand's Instagram or Facebook is connected and has posts."}
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {metrics.map((m) => (
            <Card key={m.label}>
              <CardHeader className="pb-2">
                <CardDescription className="text-xs">{m.label}</CardDescription>
                <CardTitle className="text-2xl tabular-nums">{m.value}</CardTitle>
                {m.note && <p className="text-xs text-muted-foreground">{m.note}</p>}
              </CardHeader>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}
