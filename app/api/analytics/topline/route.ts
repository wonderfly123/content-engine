/**
 * GET /api/analytics/topline?brandId=...&channel=instagram|facebook&range=7d|30d|90d|all|custom[&from&to][&compare=1]
 *
 * Summary cards for ONE channel (Instagram unless Facebook is selected):
 * followers (total + change in the window), views, reach, average watch time,
 * shares + saves, posts published.
 *
 * Instagram views and reach are account-wide for 7/30/90-day windows (everything people saw in
 * the window, old posts included). For "all time", and whenever the account call fails, they are
 * summed from the posts published in the window instead; `viewsSource` says which.
 *
 * With compare=1 (and a range other than "all") the response also has `previous`: views (account-wide
 * only; null when the current views are post sums) and stayed-past-3s for the window of equal length
 * just before, or null.
 */
import { NextResponse, type NextRequest } from "next/server";
import { guard, requireBrand } from "@/lib/auth/workspace";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { filterRows, summarizePosts } from "@/lib/analytics/aggregate";
import { activeChannel, parseFilters, previousRange, resolveRange, type AnalyticsFilters } from "@/lib/analytics/filters";
import {
  loadEnabledChannels,
  loadFollowerSeries,
  loadPostAggRows,
} from "@/lib/analytics/queries";
import { fetchInstagramAccountTotals, fetchInstagramFollowerFlow } from "@/lib/publishing/meta-graph";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({ brandId: z.string().uuid(), compare: z.literal("1").nullable().catch(null) });

interface PreviousNumbers {
  /** Null when views are summed from posts: older posts have had longer to collect views, so the two windows would not compare fairly. */
  views: number | null;
  stayedPast3sPct: number | null;
}

/**
 * The same two numbers for the window before this one. `account` is the Instagram login when the current
 * views are account-wide; null when they are post sums, and then there is no previous views figure.
 * Returns null on any failure: a missing comparison must never fail the request.
 */
async function loadPrevious(args: {
  brandId: string;
  enabledChannels: Awaited<ReturnType<typeof loadEnabledChannels>>;
  filters: AnalyticsFilters;
  range: { start: Date; end: Date };
  account: { accountId: string; accessToken: string } | null;
}): Promise<PreviousNumbers | null> {
  const { brandId, enabledChannels, filters, account } = args;
  try {
    const { start, end } = previousRange(args.range);
    const [rows, totals] = await Promise.all([
      loadPostAggRows(brandId, start, end, enabledChannels),
      account ? fetchInstagramAccountTotals({ ...account, since: start, until: end }) : null,
    ]);
    const summary = summarizePosts(filterRows(rows, { ...filters, channels: [activeChannel(filters)] }, { start, end }));
    return { views: totals ? totals.views : null, stayedPast3sPct: summary.stayedPast3sPct };
  } catch {
    return null;
  }
}

export const GET = guard(async (req: NextRequest) => {
  const sp = req.nextUrl.searchParams;
  const parsed = querySchema.safeParse({ brandId: sp.get("brandId"), compare: sp.get("compare") });
  if (!parsed.success) {
    return NextResponse.json({ data: null, error: { code: "invalid_query" } }, { status: 400 });
  }
  const { brandId, compare } = parsed.data;
  await requireBrand(brandId);
  const filters = parseFilters(sp);
  const channel = activeChannel(filters);
  const { start, end } = resolveRange(filters);

  try {
    const enabledChannels = await loadEnabledChannels(brandId);
    const [rows, followerSeries] = await Promise.all([
      loadPostAggRows(brandId, start, end, enabledChannels),
      loadFollowerSeries(brandId, new Date("2010-01-01T00:00:00Z"), end, channel),
    ]);
    const summary = summarizePosts(filterRows(rows, { ...filters, channels: [channel] }, { start, end }));

    // Followers: latest known total, and how it moved inside the window.
    const known = followerSeries.filter((s) => s.followerCount != null);
    const inWindow = known.filter((s) => s.pulledAt >= start && s.pulledAt <= end);
    const total = known.length ? (known[known.length - 1]!.followerCount ?? 0) : null;
    const change = inWindow.length >= 2 ? (inWindow[inWindow.length - 1]!.followerCount ?? 0) - (inWindow[0]!.followerCount ?? 0) : null;

    let views = summary.views;
    let reach = summary.reach;
    let viewsSource: "account" | "posts" = "posts";
    let reachIsSummed = summary.postsPublished > 1;
    let followerFlow: { gained: number; lost: number } | null = null;
    let account: { accountId: string; accessToken: string } | null = null;
    if (channel === "instagram" && filters.dateRange !== "all" && filters.dateRange !== "custom") {
      try {
        const [conn] = await db
          .select()
          .from(schema.channelConnections)
          .where(and(eq(schema.channelConnections.brandId, brandId), eq(schema.channelConnections.channel, "instagram")))
          .limit(1);
        const accountId = conn?.metaJson.igBusinessId ?? conn?.externalAccountId;
        if (conn && conn.status === "connected" && accountId) {
          const [totals, flow] = await Promise.all([
            fetchInstagramAccountTotals({ accountId, accessToken: conn.accessToken, since: start, until: end }),
            // Instagram's own count of follows and unfollows; a failure here must not lose the views.
            fetchInstagramFollowerFlow({ accountId, accessToken: conn.accessToken, since: start, until: end }).catch(() => null),
          ]);
          views = totals.views;
          reach = totals.reach;
          reachIsSummed = totals.reachIsSummed;
          viewsSource = "account";
          account = { accountId, accessToken: conn.accessToken };
          followerFlow = flow;
        }
      } catch {
        // Fall back to the per-post sums already computed.
      }
    }

    const previous =
      compare && filters.dateRange !== "all"
        ? await loadPrevious({ brandId, enabledChannels, filters, range: { start, end }, account })
        : undefined;

    return NextResponse.json({
      data: {
        channel,
        enabledChannels,
        current: {
          followers: {
            total,
            // Prefer Instagram's follows/unfollows for the window; fall back to our own daily snapshots.
            gained: followerFlow?.gained ?? null,
            lost: followerFlow?.lost ?? null,
            net: followerFlow ? followerFlow.gained - followerFlow.lost : change,
          },
          views,
          reach,
          reachIsSummed,
          viewsSource,
          avgWatchSec: summary.avgWatchSec,
          stayedPast3sPct: summary.stayedPast3sPct,
          sharesPer1kViews: summary.sharesPer1kViews,
          savesPer1kViews: summary.savesPer1kViews,
          sharesAndSaves: summary.sharesAndSaves,
          postsPublished: summary.postsPublished,
        },
        ...(previous !== undefined && { previous }),
      },
      error: null,
    });
  } catch (err) {
    return NextResponse.json(
      { data: null, error: { code: "query_failed", message: (err as Error).message } },
      { status: 500 },
    );
  }
});
