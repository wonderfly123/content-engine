/**
 * GET /api/analytics/posts
 *
 * Returns the sortable post-table data: thumbnail, channel, format, title,
 * published date, reach, ER, saves, follower delta (best-effort).
 *
 * The table sorts client-side (URL-bound) over the returned rows.
 */

import { NextResponse, type NextRequest } from "next/server";
import { guard, requireBrand } from "@/lib/auth/workspace";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import {
  assets,
  briefs,
  draftAssets,
  drafts,
  posts,
} from "@/lib/db/schema";
import { activeChannel, parseFilters, resolveRange } from "@/lib/analytics/filters";
import { engagementOf, filterRows, typicalViews } from "@/lib/analytics/aggregate";
import {
  loadEnabledChannels,
  loadPostAggRows,
} from "@/lib/analytics/queries";
import { postMedia, type PostAsset } from "@/lib/analytics/post-media";
import { resolveStorageUrl } from "@/lib/storage/r2";

export const runtime = "nodejs";

const querySchema = z.object({ brandId: z.string().uuid() });

export const GET = guard(async (req: NextRequest) => {
  const sp = req.nextUrl.searchParams;
  const parsed = querySchema.safeParse({ brandId: sp.get("brandId") });
  if (!parsed.success) {
    return NextResponse.json(
      { data: null, error: { code: "invalid_query" } },
      { status: 400 },
    );
  }
  const { brandId } = parsed.data;
  await requireBrand(brandId);
  const filters = parseFilters(sp);
  const { start, end } = resolveRange(filters);

  try {
    const enabledChannels = await loadEnabledChannels(brandId);
    const rows = await loadPostAggRows(brandId, start, end, enabledChannels);
    const filtered = filterRows(rows, { ...filters, channels: [activeChannel(filters)] }, { start, end });

    // Enrich with title (from brief) + picture (from the cover or primary draft_asset).
    const postIds = filtered.map((r) => r.postId);
    if (postIds.length === 0) {
      return NextResponse.json({ data: { posts: [] }, error: null });
    }

    // Fetch brief title + caption + cover and primary assets per post.
    const metaRows = await db
      .select({
        postId: posts.id,
        briefTitle: briefs.title,
        caption: drafts.caption,
        role: draftAssets.role,
        kind: assets.kind,
        thumbnailUrl: assets.thumbnailUrl,
        storageUrl: assets.storageUrl,
      })
      .from(posts)
      .innerJoin(drafts, eq(drafts.id, posts.draftId))
      .innerJoin(briefs, eq(briefs.id, drafts.briefId))
      .leftJoin(draftAssets, and(
        eq(draftAssets.draftId, drafts.id),
        inArray(draftAssets.role, ["primary", "cover"]),
      ))
      .leftJoin(assets, eq(assets.id, draftAssets.assetId))
      .where(inArray(posts.id, postIds))
      .orderBy(asc(draftAssets.slotIndex));

    const metaById = new Map<string, (typeof metaRows)[number]>();
    const assetsById = new Map<string, PostAsset[]>();
    metaRows.forEach((m) => {
      // One row per attached asset: the brief and caption are the same on each.
      metaById.set(m.postId, m);
      const { role, kind, storageUrl, thumbnailUrl } = m;
      if (!role || !kind || !storageUrl) return;
      assetsById.set(m.postId, [...(assetsById.get(m.postId) ?? []), { role, kind, storageUrl, thumbnailUrl }]);
    });

    // "Your typical post" comes from the whole history, not just the window being viewed.
    const history = filterRows(
      await loadPostAggRows(brandId, new Date("2010-01-01T00:00:00Z"), new Date(), enabledChannels),
      { ...filters, channels: [activeChannel(filters)], formats: [], icpId: null },
      { start: new Date("2010-01-01T00:00:00Z"), end: new Date() },
    );

    const enriched = filtered.map((r) => {
      const m = metaById.get(r.postId);
      const er = engagementOf(r);
      return {
        postId: r.postId,
        channel: r.channel,
        format: r.format,
        title:
          (m?.briefTitle && m.briefTitle.length > 0
            ? m.briefTitle
            : (m?.caption ?? "").slice(0, 60)) || "(untitled)",
        publishedAt: r.publishedAt,
        ...postMedia(assetsById.get(r.postId) ?? [], resolveStorageUrl),
        reach: r.reach,
        views: r.impressions,
        avgWatchSec: r.avgWatchSec ?? null,
        // Percent of the video watched, only where the length is known.
        watchedPct: r.avgWatchSec != null && r.durationSec ? (r.avgWatchSec / r.durationSec) * 100 : null,
        stayedPast3sPct: r.skipRate == null ? null : 100 - r.skipRate,
        isTrial: Boolean(r.isTrial),
        vsTypical: (() => {
          const typical = typicalViews(history, r);
          return typical && (r.impressions ?? 0) > 0 ? (r.impressions ?? 0) / typical : null;
        })(),
        likes: r.likes,
        comments: r.comments,
        shares: r.shares,
        engagementRate: er.rate,
        saves: r.saves,
        followsFromPost: r.followsFromPost,
      };
    });

    return NextResponse.json({ data: { posts: enriched }, error: null });
  } catch (err) {
    return NextResponse.json(
      { data: null, error: { code: "query_failed", message: (err as Error).message } },
      { status: 500 },
    );
  }
});

