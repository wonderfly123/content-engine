/**
 * GET /api/ads/summary
 *
 * Read-only topline + daily-trend aggregates over `ad_insights` for the Ads
 * page. Query params:
 *   - brandId (required, uuid) — ad tables carry brand_id directly.
 *   - days (optional, default 30, clamped 7-90) — trailing window.
 *
 * Blended CTR/CPC are computed from summed totals (clicks/impressions,
 * spend/clicks), never by averaging the per-row ctr/cpc columns. The query
 * itself lives in lib/ads/queries.ts.
 */

import { NextResponse, type NextRequest } from "next/server";
import { guard, requireBrand } from "@/lib/auth/workspace";
import { z } from "zod";
import { clampDays, loadAdsSummary } from "@/lib/ads/queries";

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
  const days = clampDays(sp.get("days"));

  try {
    const data = await loadAdsSummary(brandId, days);
    return NextResponse.json({ data, error: null });
  } catch (err) {
    return NextResponse.json(
      {
        data: null,
        error: { code: "query_failed", message: (err as Error).message },
      },
      { status: 500 },
    );
  }
});
