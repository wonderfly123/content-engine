/**
 * Pure helpers for the plain number tiles above the Organic social board: the period, the tiles with
 * their up/down lines, and the top post. A number the account cannot report is left out, never zero.
 */
import type { ToplineMetrics } from "@/components/analytics/topline-cards";
import type { DateRangePreset } from "@/lib/analytics/filters";
import { parseYmd } from "@/lib/dates/calendar-date";

export interface Period {
  range: DateRangePreset;
  /** "YYYY-MM-DD", set only when range is "custom". */
  from: string | null;
  to: string | null;
}

export const DEFAULT_PERIOD: Period = { range: "30d", from: null, to: null };

export type LightCurrent = Pick<ToplineMetrics, "followers" | "views" | "stayedPast3sPct" | "postsPublished">;

export interface LightPrevious {
  /** Null when the route cannot compare views fairly (post sums). */
  views: number | null;
  stayedPast3sPct: number | null;
}

export interface Trend {
  direction: "up" | "down" | "flat";
  text: string;
}

export interface LightTile {
  label: string;
  value: string;
  note?: string;
  hover?: string;
  trend?: Trend;
}

export interface TopPostCandidate {
  postId: string;
  title: string;
  thumbnailUrl: string | null;
  /** A video to take a frame from when there is no picture. */
  videoUrl?: string | null;
  views: number | null;
}

/** The saved period as stored in the browser; anything unusable reads as the default. */
export function parseSavedPeriod(raw: string | null | undefined): Period {
  try {
    const p = JSON.parse(raw ?? "") as Partial<Period> | null;
    if (p?.range === "7d" || p?.range === "30d" || p?.range === "90d" || p?.range === "all") return { range: p.range, from: null, to: null };
    if (p?.range === "custom" && parseYmd(p.from) && parseYmd(p.to) && p.from! <= p.to!) return { range: "custom", from: p.from!, to: p.to! };
  } catch {
    // Not saved, or not ours.
  }
  return DEFAULT_PERIOD;
}

/** What a trend line compares against ("previous 30 days"); null when there is nothing before (all time). */
export function comparisonLabel({ range, from, to }: Period): string | null {
  if (range === "all") return null;
  if (range !== "custom") return `previous ${parseInt(range, 10)} days`;
  if (!from || !to) return null;
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  return days === 1 ? "the day before" : `the ${days} days before`;
}

/** A change under 1 (percent or point) reads as no change. */
function trendOf(change: number, unit: (rounded: number) => string, label: string): Trend {
  if (Math.abs(change) < 1) return { direction: "flat", text: "About the same" };
  return { direction: change > 0 ? "up" : "down", text: `${unit(Math.round(Math.abs(change)))} vs ${label}` };
}

function followerNote(net: number | null): string | undefined {
  if (net == null) return undefined;
  if (net === 0) return "No change in this period";
  return `${net > 0 ? "+" : "−"}${Math.abs(net).toLocaleString()} in this period`;
}

export function lightMetrics(
  current: LightCurrent | null | undefined,
  previous: LightPrevious | null | undefined,
  periodLabel: string | null,
): LightTile[] {
  if (!current) return [];
  const out: LightTile[] = [];
  const f = current.followers;
  if (f.total != null) {
    out.push({
      label: "Followers",
      value: f.total.toLocaleString(),
      // All time has no "period": the change Instagram reports only reaches back so far, so it would mislead.
      note: periodLabel === null ? undefined : followerNote(f.net),
      hover: f.gained != null && f.lost != null ? `${f.gained.toLocaleString()} gained · ${f.lost.toLocaleString()} lost` : undefined,
    });
  }
  if (current.postsPublished > 0 || current.views > 0) {
    out.push({
      label: "Views",
      value: current.views.toLocaleString(),
      trend:
        periodLabel && previous?.views
          ? trendOf(((current.views - previous.views) / previous.views) * 100, (n) => `${n.toLocaleString()}%`, periodLabel)
          : undefined,
    });
  }
  if (current.stayedPast3sPct != null) {
    out.push({
      label: "Kept watching past 3 sec",
      value: `${current.stayedPast3sPct.toFixed(0)}%`,
      trend:
        periodLabel && previous?.stayedPast3sPct
          ? trendOf(current.stayedPast3sPct - previous.stayedPast3sPct, (n) => `${n} ${n === 1 ? "pt" : "pts"}`, periodLabel)
          : undefined,
    });
  }
  return out;
}

/** The post with the most views, or null when none has any. */
export function topPost<T extends TopPostCandidate>(posts: readonly T[] | null | undefined): T | null {
  let best: T | null = null;
  for (const p of posts ?? []) if ((p.views ?? 0) > (best?.views ?? 0)) best = p;
  return best;
}
