import { NextResponse, type NextRequest } from "next/server";
import { queueRetag } from "@/lib/assets/retag-request";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { assets } from "@/lib/db/schema";

export const runtime = "nodejs";
export const maxDuration = 300;

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/assets/[id]/retag: "Tag again" for one asset. Answers 202 { queued: 1 } at once; the asset shows
 * "Tagging…" until the AI is done. 202 { queued: 0 } for a logo or audio file, which are never tagged.
 */
export const POST = guard(async (req: NextRequest, ctx: Ctx): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const { brandId } = await requireOwned(assets, id);
  const queued = await queueRetag(brandId, [id], req.nextUrl.origin);
  return NextResponse.json({ queued: queued.length, ids: queued }, { status: 202 });
});
