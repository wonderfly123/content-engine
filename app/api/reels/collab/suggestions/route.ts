import { NextResponse, type NextRequest } from "next/server";
import { loadCutSuggestions } from "@/lib/assets/instagram-accounts";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { assetIdsOf, hasCloudClips } from "@/lib/reels/cloud-clips";
import { getUploadedRow } from "@/lib/reels/stores/cloud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reels/collab/suggestions?ref=
 *
 * Who to suggest in "Collab with" for one cut, best first: { suggestions: [{ handle, reason }] }. The accounts of the
 * events its footage came from (most clips first, the client's account first in each event), then the people tagged on
 * that footage who have an Instagram account. Only the cut's own brand is read. A cut with no library footage has none.
 */
export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  const ref = req.nextUrl.searchParams.get("ref");
  const access = await requireOwned(schema.reelCuts, ref);
  const row = await getUploadedRow(access, ref as string);
  if (!row || !hasCloudClips(row.cut)) return NextResponse.json({ suggestions: [] });
  const counts = new Map<string, number>(assetIdsOf(row.cut).map((id) => [id, 0]));
  for (const c of row.cut.clips?.list ?? []) {
    const id = c.assetId.toLowerCase();
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return NextResponse.json({ suggestions: await loadCutSuggestions(access.brandId, counts) });
});
