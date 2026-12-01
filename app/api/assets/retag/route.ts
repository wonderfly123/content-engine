import { NextResponse, type NextRequest } from "next/server";
import { eventAssetIds, failedAssetIds, queueRetag, retagBodySchema } from "@/lib/assets/retag-request";
import { guard, requireBrand } from "@/lib/auth/workspace";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * POST /api/assets/retag { brandId, assetIds: [up to 50] }: "Tag again" for a list. Answers 202 { queued, ids } at once;
 * assets of another brand, logos and audio are left out of `ids`. { brandId, failed: true } tags again the brand's
 * failed ones instead (up to 50 per call; `remaining` says how many are left for another call). { brandId, eventId } tags
 * again an event's assets (up to 50, longest untagged first, none still tagging; `remaining` says how many more).
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const parsed = retagBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  const { brandId } = await requireBrand(parsed.data.brandId);
  if ("failed" in parsed.data) {
    const { ids, remaining } = await failedAssetIds(brandId);
    const queued = await queueRetag(brandId, ids, req.nextUrl.origin);
    return NextResponse.json({ queued: queued.length, ids: queued, remaining }, { status: 202 });
  }
  if ("eventId" in parsed.data) {
    const { ids, remaining } = await eventAssetIds(brandId, parsed.data.eventId);
    const queued = await queueRetag(brandId, ids, req.nextUrl.origin);
    return NextResponse.json({ queued: queued.length, ids: queued, remaining }, { status: 202 });
  }
  const queued = await queueRetag(brandId, parsed.data.assetIds, req.nextUrl.origin);
  return NextResponse.json({ queued: queued.length, ids: queued }, { status: 202 });
});
