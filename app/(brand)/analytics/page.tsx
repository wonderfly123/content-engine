"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { FilterBar } from "@/components/analytics/filter-bar";
import { toplineTiles, type ToplineMetrics } from "@/components/analytics/topline-cards";
import { trendTiles } from "@/components/analytics/trend-charts";
import { calloutTiles } from "@/components/analytics/callout-cards";
import { TileGrid, type AnalyticsTile } from "@/components/analytics/tile-grid";
import { useTileLayout } from "@/components/analytics/use-tile-layout";
import { Button } from "@/components/ui/button";
import { PostTable, type AnalyticsPostRow } from "@/components/analytics/post-table";
import { toast } from "sonner";
import { useBrandStore, useCan } from "@/lib/stores/brand-store";
import type { Channel } from "@/lib/db/enums";

interface TrendsPayload {
  views: Array<Record<string, number | string>>;
  engagement: Array<Record<string, number | string>>;
  newFollowers: Array<Record<string, number | string>>;
}

export default function AnalyticsPage() {
  const brand = useBrandStore((s) => s.active);
  // Pulling fresh numbers is a write to the server, so a Viewer does not get the button.
  const canRefresh = useCan("edit");
  const searchParams = useSearchParams();
  const qs = searchParams.toString();

  const [topline, setTopline] = useState<{
    current: ToplineMetrics;
    channel: "instagram" | "facebook";
  } | null>(null);
  const [trends, setTrends] = useState<TrendsPayload | null>(null);
  const [enabledChannels, setEnabledChannels] = useState<Channel[] | null>(null);
  const [posts, setPosts] = useState<AnalyticsPostRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [lastSynced, setLastSynced] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [editingLayout, setEditingLayout] = useState(false);
  const tileLayout = useTileLayout(brand?.id);

  // Escape leaves edit mode.
  useEffect(() => {
    if (!editingLayout) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setEditingLayout(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingLayout]);

  // Brand callouts — could come from /api/brands/[id]; for now read empty.
  const [whatWorks] = useState<string[] | undefined>(undefined);
  const [whatToAvoid] = useState<string[] | undefined>(undefined);

  useEffect(() => {
    if (!brand) return;
    let cancelled = false;
    setLoading(true);
    const params = new URLSearchParams(qs);
    params.set("brandId", brand.id);
    const u = (path: string) => `/api/analytics/${path}?${params.toString()}`;

    Promise.all([
      fetch(u("topline")).then((r) => r.json()),
      fetch(u("trends")).then((r) => r.json()),
      fetch(u("posts")).then((r) => r.json()),
    ])
      .then(([t, tr, p]) => {
        if (cancelled) return;
        if (t.data) {
          setTopline({ current: t.data.current, channel: t.data.channel });
          if (Array.isArray(t.data.enabledChannels)) {
            setEnabledChannels(t.data.enabledChannels as Channel[]);
          }
        }
        if (tr.data) setTrends(tr.data);
        if (p.data) setPosts(p.data.posts);
        // When the numbers were last pulled from Instagram / Facebook, not when this page loaded.
        setLastSynced(tr.data?.lastSyncedAt ? new Date(tr.data.lastSyncedAt).toLocaleString() : "never");
      })
      .catch(() => {
        if (!cancelled) {
          setTopline(null);
          setTrends(null);
          setPosts([]);
        }
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [brand, qs, reloadKey]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const res = await fetch("/api/analytics/refresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ brandId: brand?.id }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setReloadKey((k) => k + 1);
    } catch {
      toast.error("Couldn't pull fresh numbers. Try again in a minute.");
    } finally {
      setRefreshing(false);
    }
  };

  // Every card on the page, handed to the grid by id.
  const placeholder = <div className="h-full rounded-md border bg-card" />;
  const tiles: AnalyticsTile[] = [
    ...toplineTiles(topline?.current, loading || !topline),
    ...(trends
      ? trendTiles({
          views: trends.views as never,
          engagement: trends.engagement as never,
          newFollowers: trends.newFollowers as never,
        })
      : (["chart-views", "chart-engagement", "chart-new-followers"] as const).map((id) => ({ id, node: placeholder }))),
    ...calloutTiles(whatWorks, whatToAvoid),
    { id: "posts", node: <PostTable rows={posts} loading={loading} /> },
  ];

  // Layout controls live in the toolbar. Dragging and resizing are desktop only, so they hide below md.
  const layoutControls = (
    <div className="hidden items-center gap-2 md:flex">
      {editingLayout ? (
        <>
          <Button variant="outline" size="sm" className="h-7" onClick={tileLayout.reset}>
            Reset layout
          </Button>
          <Button size="sm" className="h-7" onClick={() => setEditingLayout(false)}>
            Done
          </Button>
        </>
      ) : (
        <Button variant="outline" size="sm" className="h-7" onClick={() => setEditingLayout(true)}>
          Edit layout
        </Button>
      )}
    </div>
  );

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <h2 className="text-2xl font-semibold tracking-tight">Organic</h2>

      <FilterBar
        lastSyncedAt={lastSynced}
        enabledChannels={enabledChannels}
        onRefresh={canRefresh ? refresh : undefined}
        refreshing={refreshing}
        actions={layoutControls}
      />

      <TileGrid tiles={tiles} layout={tileLayout.layout} onLayoutChange={tileLayout.save} editing={editingLayout} />
    </div>
  );
}
