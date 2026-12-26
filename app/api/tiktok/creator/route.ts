/** What the brand's TikTok account may post right now: TikTok requires the schedule form to show it fresh. A brand admin's, like scheduling. */
import { NextResponse, type NextRequest } from "next/server";
import { guard, requireBrandAdmin } from "@/lib/auth/workspace";
import { PublisherError, TikTokPublisher } from "@/lib/publishing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = guard(async (req: NextRequest) => {
  const { brandId } = await requireBrandAdmin(req.nextUrl.searchParams.get("brandId"));
  try {
    return NextResponse.json({ creator: await new TikTokPublisher().creatorInfo(brandId) });
  } catch (err) {
    if (err instanceof PublisherError) return NextResponse.json({ error: err.message }, { status: 409 });
    throw err;
  }
});
