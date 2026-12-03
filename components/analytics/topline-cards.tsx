"use client";

import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { AnalyticsTile } from "@/components/analytics/tile-grid";
import type { TileId } from "@/lib/analytics/tile-layout";

/** Summary for one channel over the selected window (see /api/analytics/topline). */
export interface ToplineMetrics {
  followers: { total: number | null; gained: number | null; lost: number | null; net: number | null };
  views: number;
  sharesPer1kViews: number | null;
  savesPer1kViews: number | null;
  stayedPast3sPct: number | null;
  postsPublished: number;
}

const signed = (n: number) => `${n > 0 ? "+" : ""}${n.toLocaleString()}`;
const rate = (n: number | null) => (n == null ? "—" : n >= 10 ? n.toFixed(0) : n.toFixed(1));

/** Ordered for follower growth: the goal first, then the things that drive it. One tile per number, for the layout grid. */
export function toplineTiles(current: ToplineMetrics | undefined, loading?: boolean): AnalyticsTile[] {
  if (loading || !current) {
    return STAT_TILE_IDS.map((id) => ({
      id,
      node: (
        <Card className="h-full">
          <CardHeader className="pb-2">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-1 h-7 w-16" />
          </CardHeader>
        </Card>
      ),
    }));
  }
  const f = current.followers;
  return [
    { id: "followers", node: <Tile label="Followers" value={f.total == null ? "—" : f.total.toLocaleString()} /> },
    {
      id: "net-new-followers",
      node: (
        <Tile
          label="Net new followers"
          value={f.net == null ? "—" : signed(f.net)}
          note={f.gained != null && f.lost != null ? `${f.gained.toLocaleString()} gained · ${f.lost.toLocaleString()} lost` : undefined}
        />
      ),
    },
    { id: "views", node: <Tile label="Views" value={current.views.toLocaleString()} /> },
    { id: "shares-per-1k", node: <Tile label="Shares per 1K views" value={rate(current.sharesPer1kViews)} /> },
    { id: "saves-per-1k", node: <Tile label="Saves per 1K views" value={rate(current.savesPer1kViews)} /> },
    {
      id: "stayed-past-3s",
      node: <Tile label="Stayed past 3 sec" value={current.stayedPast3sPct == null ? "—" : `${current.stayedPast3sPct.toFixed(0)}%`} />,
    },
  ];
}

const STAT_TILE_IDS: TileId[] = ["followers", "net-new-followers", "views", "shares-per-1k", "saves-per-1k", "stayed-past-3s"];

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardDescription className="text-xs">{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </CardHeader>
    </Card>
  );
}
