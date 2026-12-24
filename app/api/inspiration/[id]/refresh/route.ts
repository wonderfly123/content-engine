import { NextResponse, type NextRequest } from "next/server";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { inspirationAccounts } from "@/lib/db/schema";
import { refreshInspirationAccount } from "@/lib/inspiration/accounts";

export const runtime = "nodejs";
export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/inspiration/[id]/refresh: reads the account's reels again: { account, reels }. A fetch that fails is
 * reported on the account (`lastError`).
 */
export const POST = guard(async (_req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const { brandId } = await requireOwned(inspirationAccounts, id);
  const result = await refreshInspirationAccount(brandId, id);
  if (!result) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json(result);
});
