/**
 * GET /api/ads/campaigns
 *
 * Campaign metadata + trailing-30d performance aggregates for the Ads page.
 * Query params:
 *   - brandId (required, uuid)
 *
 * Two queries (campaign list + insights grouped by campaign_id) merged in JS;
 * blended CTR/CPC from totals. Sorted by 30d spend desc. The queries live in
 * lib/ads/queries.ts.
 */

import { NextResponse, type NextRequest } from "next/server";
import { guard, requireBrand } from "@/lib/auth/workspace";
import { z } from "zod";
import { loadAdCampaigns } from "@/lib/ads/queries";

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

  try {
    const campaigns = await loadAdCampaigns(brandId);
    return NextResponse.json({ data: { campaigns }, error: null });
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
