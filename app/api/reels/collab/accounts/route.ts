import { NextResponse, type NextRequest } from "next/server";
import { searchAccounts } from "@/lib/assets/instagram-accounts";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reels/collab/accounts?ref=&q=
 *
 * The cut's brand's saved Instagram accounts whose username or name starts with `q` (up to 8; no `q` gives the most
 * recent): { accounts: [{ handle, displayName, pictureUrl, followers }] }. Usernames of the brand's earlier
 * collaborations are saved first. Another brand's accounts are never returned.
 */
export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  const access = await requireOwned(schema.reelCuts, req.nextUrl.searchParams.get("ref"));
  const q = (req.nextUrl.searchParams.get("q") ?? "").slice(0, 60);
  return NextResponse.json({ accounts: await searchAccounts(access.brandId, q) });
});
