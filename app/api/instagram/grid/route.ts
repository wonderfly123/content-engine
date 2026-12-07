/**
 * /api/instagram/grid?brandId=...
 *   GET → what the Scheduled view needs besides the posts themselves: the brand's real Instagram posts (for the
 *         profile-grid preview), the account handle, and a fallback picture for each scheduled draft.
 *
 * Read-only. The access token stays on the server. Live posts are cached for a few minutes per brand, so opening
 * the page repeatedly does not call Meta each time. A Meta failure is reported in `liveError`, not as an HTTP error.
 */
import { NextResponse, type NextRequest } from "next/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { guard, requireBrand } from "@/lib/auth/workspace";
import { listInstagramMedia } from "@/lib/publishing/meta-graph";
import { LIVE_TILE_CAP, type LiveTile } from "@/lib/instagram/grid";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; live: LiveTile[] }>();

async function liveFor(brandId: string, accountId: string, accessToken: string): Promise<LiveTile[]> {
  const hit = cache.get(brandId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.live;
  // Stories never show on the grid, so a few extra are fetched to still fill the cap after they are dropped.
  const media = await listInstagramMedia({ accountId, accessToken, maxItems: LIVE_TILE_CAP + 10 });
  const live = media
    .filter((m) => m.productType !== "STORY")
    .slice(0, LIVE_TILE_CAP)
    .map((m): LiveTile => ({ id: m.id, permalink: m.permalink, imageUrl: m.imageUrl, timestamp: m.timestamp, mediaType: m.mediaType, productType: m.productType }));
  cache.set(brandId, { at: Date.now(), live });
  return live;
}

export const GET = guard(async (req: NextRequest) => {
  const { brandId } = await requireBrand(req.nextUrl.searchParams.get("brandId"));

  const [conn] = await db
    .select()
    .from(schema.channelConnections)
    .where(and(eq(schema.channelConnections.brandId, brandId), eq(schema.channelConnections.channel, "instagram")))
    .limit(1);
  const accountId = conn?.metaJson.igBusinessId ?? conn?.externalAccountId ?? null;
  const rawName = typeof conn?.metaJson.accountName === "string" ? conn.metaJson.accountName : null;
  const username = rawName ? rawName.replace(/^@/, "") : null;

  let live: LiveTile[] = [];
  let liveError: string | null = null;
  if (!conn || !accountId) liveError = "Instagram isn't connected for this brand.";
  else if (conn.status !== "connected") liveError = "The Instagram connection needs to be reconnected.";
  else {
    try {
      live = await liveFor(brandId, accountId, conn.accessToken);
    } catch (err) {
      console.error(`[instagram/grid] brand=${brandId}: ${(err as Error).message}`);
      liveError = "Couldn't load your live Instagram posts right now.";
    }
  }

  // First attached picture of each unpublished post's draft, for a post that has no reel cut.
  const draftThumbs: Record<string, string> = {};
  const pending = await db
    .select({ draftId: schema.posts.draftId })
    .from(schema.posts)
    .where(and(eq(schema.posts.brandId, brandId), inArray(schema.posts.status, ["queued", "publishing", "failed"])))
    .limit(100);
  if (pending.length > 0) {
    const rows = await db
      .select({ draftId: schema.draftAssets.draftId, thumb: schema.assets.thumbnailUrl })
      .from(schema.draftAssets)
      .innerJoin(schema.assets, eq(schema.assets.id, schema.draftAssets.assetId))
      .where(inArray(schema.draftAssets.draftId, pending.map((p) => p.draftId)))
      .orderBy(asc(schema.draftAssets.slotIndex));
    for (const r of rows) if (r.thumb && !draftThumbs[r.draftId]) draftThumbs[r.draftId] = r.thumb;
  }

  return NextResponse.json(
    { data: { username, live, liveError, draftThumbs }, error: null },
    { headers: { "Cache-Control": "private, max-age=60" } },
  );
});
