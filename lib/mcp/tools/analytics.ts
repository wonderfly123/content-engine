/**
 * Analytics tools (read only): topline numbers and trends for a date range, a table of post
 * performance, and one post's numbers over time. They use the same lib/analytics loaders and
 * aggregations as app/api/analytics/**. The refresh route is not exposed, and nothing here calls
 * Instagram or Facebook: views and reach are summed from the posts in the window.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { analyticsSnapshots, briefs, drafts, posts } from "@/lib/db/schema";
import {
  buildEngagementTrend,
  buildFollowerTrend,
  buildReachTrend,
  buildViewsTrend,
  engagementOf,
  filterRows,
  summarizePosts,
  typicalViews,
} from "@/lib/analytics/aggregate";
import { activeChannel, ANALYTICS_CHANNELS, parseFilters, resolveRange, type AnalyticsFilters } from "@/lib/analytics/filters";
import { loadEnabledChannels, loadFollowerSeries, loadLastSyncedAt, loadPostAggRows } from "@/lib/analytics/queries";
import { defineTool } from "../registry";
import { clip, idArg, isoOrNull, MAX_PAGE, requireBrandRecord } from "./helpers";

const MAX_TREND_POINTS = 120;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const rangeArgs = {
  range: z.enum(["7d", "30d", "90d", "all", "custom"]).optional().describe("The window: 7d, 30d (default), 90d, all, or custom with from and to."),
  from: z.string().regex(DAY).optional().describe("First day, YYYY-MM-DD (custom range only)."),
  to: z.string().regex(DAY).optional().describe("Last day, YYYY-MM-DD (custom range only)."),
  channel: z.enum(ANALYTICS_CHANNELS).optional().describe("instagram (default) or facebook. Their numbers are reported separately."),
};

/** The analytics page's own filter parsing, fed from the tool's arguments. A custom range needs both days. */
export function filtersFrom(args: { range?: string; from?: string; to?: string; channel?: string }): AnalyticsFilters | { error: string } {
  const sp = new URLSearchParams();
  if (args.range) sp.set("range", args.range);
  if (args.channel) sp.set("channel", args.channel);
  if (args.from) sp.set("from", args.from);
  if (args.to) sp.set("to", args.to);
  const filters = parseFilters(sp);
  if (filters.dateRange === "custom" && (!filters.from || !filters.to)) return { error: "A custom range needs both `from` and `to` (YYYY-MM-DD)." };
  if (filters.dateRange === "custom" && filters.from! > filters.to!) return { error: "`from` must not be after `to`." };
  return filters;
}

/** A series cut to its newest points, with a flag when it was cut. */
function capSeries<T>(points: T[]): { points: T[]; truncated?: boolean } {
  return points.length > MAX_TREND_POINTS ? { points: points.slice(-MAX_TREND_POINTS), truncated: true } : { points };
}

export const getAnalyticsSummary = defineTool({
  name: "get_analytics_summary",
  title: "Analytics summary",
  description:
    "Topline numbers for one channel over a date range (followers, views, reach, watch time, shares and saves, posts published) plus daily trends. Use it to answer how the account is doing.",
  feature: "analytics",
  mode: "read",
  brandScoped: true,
  input: rangeArgs,
  handler: async (args, ctx) => {
    const filters = filtersFrom(args);
    if ("error" in filters) return filters;
    const brandId = ctx.brand!.id;
    const channel = activeChannel(filters);
    const { start, end } = resolveRange(filters);
    const enabled = await loadEnabledChannels(brandId);
    const [rows, followerSeries, followerWindow, lastSyncedAt] = await Promise.all([
      loadPostAggRows(brandId, start, end, enabled),
      loadFollowerSeries(brandId, start, end, channel),
      loadFollowerSeries(brandId, new Date("2010-01-01T00:00:00Z"), end, channel),
      loadLastSyncedAt(brandId),
    ]);
    const inWindow = filterRows(rows, { ...filters, channels: [channel] }, { start, end });
    const summary = summarizePosts(inWindow);

    // Followers: latest known total, and how it moved inside the window (our own daily snapshots).
    const known = followerWindow.filter((s) => s.followerCount != null);
    const total = known.length ? (known[known.length - 1]!.followerCount ?? 0) : null;
    const within = followerSeries.filter((s) => s.followerCount != null);
    const net = within.length >= 2 ? (within[within.length - 1]!.followerCount ?? 0) - (within[0]!.followerCount ?? 0) : null;

    return {
      brand: ctx.brand!.slug,
      channel,
      range: { preset: filters.dateRange, start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) },
      lastSyncedAt: isoOrNull(lastSyncedAt),
      topline: {
        followers: { total, netChangeInWindow: net },
        views: summary.views,
        reach: summary.reach,
        reachIsSummedAcrossPosts: summary.postsPublished > 1,
        viewsSource: "posts",
        avgWatchSec: summary.avgWatchSec,
        stayedPast3sPct: summary.stayedPast3sPct,
        sharesPer1kViews: summary.sharesPer1kViews,
        savesPer1kViews: summary.savesPer1kViews,
        sharesAndSaves: summary.sharesAndSaves,
        postsPublished: summary.postsPublished,
      },
      trends: {
        views: capSeries(buildViewsTrend(inWindow)),
        reach: capSeries(buildReachTrend(inWindow, "all")),
        engagementRate: capSeries(buildEngagementTrend(inWindow)),
        followers: capSeries(buildFollowerTrend(followerSeries)),
      },
    };
  },
});

const SORTS = ["date", "views", "reach", "engagement", "saves", "shares"] as const;

export const listPostPerformance = defineTool({
  name: "list_post_performance",
  title: "Post performance",
  description:
    "The published posts in a date range with their numbers (views, reach, likes, comments, shares, saves, engagement rate, and how they compare with a typical post). Sort by date, views, reach, engagement, saves or shares to find the best or worst.",
  feature: "analytics",
  mode: "read",
  brandScoped: true,
  input: {
    ...rangeArgs,
    sort: z.enum(SORTS).optional().describe("date (newest first, default), views, reach, engagement, saves or shares (highest first)."),
    limit: z.number().int().min(1).max(MAX_PAGE).optional().describe(`How many posts (default 20, at most ${MAX_PAGE}).`),
  },
  handler: async (args, ctx) => {
    const filters = filtersFrom(args);
    if ("error" in filters) return filters;
    const brandId = ctx.brand!.id;
    const channel = activeChannel(filters);
    const { start, end } = resolveRange(filters);
    const limit = Math.min(MAX_PAGE, args.limit ?? 20);
    const enabled = await loadEnabledChannels(brandId);
    const rows = await loadPostAggRows(brandId, start, end, enabled);
    const filtered = filterRows(rows, { ...filters, channels: [channel] }, { start, end });
    if (filtered.length === 0) return { posts: [], total: 0, hasMore: false };

    const titles = await db
      .select({ postId: posts.id, briefTitle: briefs.title, caption: drafts.caption })
      .from(posts)
      .innerJoin(drafts, eq(drafts.id, posts.draftId))
      .innerJoin(briefs, eq(briefs.id, drafts.briefId))
      .where(inArray(posts.id, filtered.map((r) => r.postId)));
    const titleOf = new Map(titles.map((t) => [t.postId, t.briefTitle || t.caption.slice(0, 60) || "(untitled)"]));

    // "Your typical post" comes from the whole history, not just the window.
    const history = filterRows(
      await loadPostAggRows(brandId, new Date("2010-01-01T00:00:00Z"), new Date(), enabled),
      { ...filters, channels: [channel], formats: [], icpId: null },
      { start: new Date("2010-01-01T00:00:00Z"), end: new Date() },
    );

    const enriched = filtered.map((r) => {
      const er = engagementOf(r);
      const typical = typicalViews(history, r);
      return {
        postId: r.postId,
        title: titleOf.get(r.postId) ?? "(untitled)",
        channel: r.channel,
        format: r.format,
        publishedAt: isoOrNull(r.publishedAt),
        views: r.impressions,
        reach: r.reach,
        likes: r.likes,
        comments: r.comments,
        shares: r.shares,
        saves: r.saves,
        engagementRate: er.rate,
        avgWatchSec: r.avgWatchSec ?? null,
        stayedPast3sPct: r.skipRate == null ? null : 100 - r.skipRate,
        followsFromPost: r.followsFromPost,
        timesTypicalViews: typical && (r.impressions ?? 0) > 0 ? (r.impressions ?? 0) / typical : null,
        isTrial: Boolean(r.isTrial),
      };
    });
    const sort = args.sort ?? "date";
    const key = { views: "views", reach: "reach", engagement: "engagementRate", saves: "saves", shares: "shares" } as const;
    enriched.sort((a, b) =>
      sort === "date"
        ? (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "")
        : Number(b[key[sort]] ?? 0) - Number(a[key[sort]] ?? 0),
    );
    return { channel, posts: enriched.slice(0, limit), total: enriched.length, hasMore: enriched.length > limit };
  },
});

export const getPostAnalytics = defineTool({
  name: "get_post_analytics",
  title: "Post analytics",
  description: "One post's numbers: what was posted, when, and how its views, reach, likes, comments, shares and saves changed over time. Use it after list_post_performance or list_posts to look closer.",
  feature: "analytics",
  mode: "read",
  brandScoped: true,
  input: { postId: idArg("post") },
  handler: async ({ postId }, ctx) => {
    const { brandId } = await requireBrandRecord(ctx, posts, postId);
    const [head] = await db
      .select({
        channel: posts.channel,
        status: posts.status,
        scheduledFor: posts.scheduledFor,
        publishedAt: posts.publishedAt,
        externalUrl: posts.externalUrl,
        format: drafts.format,
        caption: drafts.caption,
        briefTitle: briefs.title,
      })
      .from(posts)
      .innerJoin(drafts, eq(drafts.id, posts.draftId))
      .innerJoin(briefs, eq(briefs.id, drafts.briefId))
      .where(and(eq(posts.id, postId), eq(posts.brandId, brandId)))
      .limit(1);
    if (!head) return { error: "That post was not found." };
    const snapshots = await db
      .select({
        pulledAt: analyticsSnapshots.pulledAt,
        reach: analyticsSnapshots.reach,
        impressions: analyticsSnapshots.impressions,
        likes: analyticsSnapshots.likes,
        comments: analyticsSnapshots.comments,
        shares: analyticsSnapshots.shares,
        saves: analyticsSnapshots.saves,
        watchTimeSec: analyticsSnapshots.watchTimeSec,
        followsFromPost: analyticsSnapshots.followsFromPost,
      })
      .from(analyticsSnapshots)
      .where(and(eq(analyticsSnapshots.postId, postId), eq(analyticsSnapshots.brandId, brandId)))
      .orderBy(asc(analyticsSnapshots.pulledAt));
    const caption = clip(head.caption, 600);
    const series = capSeries(snapshots.map((s) => ({ ...s, pulledAt: s.pulledAt.toISOString() })));
    return {
      postId,
      title: head.briefTitle,
      channel: head.channel,
      format: head.format,
      status: head.status,
      scheduledFor: head.scheduledFor.toISOString(),
      publishedAt: isoOrNull(head.publishedAt),
      link: head.externalUrl && /^https:\/\//i.test(head.externalUrl) ? head.externalUrl : null,
      caption: caption.text,
      ...(caption.truncated ? { captionTruncated: true } : {}),
      latest: snapshots.length ? { ...snapshots[snapshots.length - 1]!, pulledAt: snapshots[snapshots.length - 1]!.pulledAt.toISOString() } : null,
      history: series.points,
      ...(series.truncated ? { historyTruncated: true } : {}),
    };
  },
});

export const analyticsTools = [getAnalyticsSummary, listPostPerformance, getPostAnalytics];
