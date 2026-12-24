/**
 * /api/instagram/grid?brandId=...
 *   GET → what the Scheduled view needs besides the posts themselves: the brand's real Instagram posts (for the
 *         profile-grid preview), the account handle and profile header (picture, names, bio, counts), and a
 *         fallback picture for each scheduled draft.
 *
 * Read-only. The access token stays on the server. Live posts are cached for a few minutes per brand, so opening
 * the page repeatedly does not call Meta each time; the profile is cached with them. A Meta failure serves the last good list (up to 24h old); with none, it is reported in `liveError`, not as an HTTP error.
 */
import { NextResponse, type NextRequest } from "next/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { guard, requireBrand } from "@/lib/auth/workspace";
import { fetchInstagramProfile, listInstagramMedia } from "@/lib/publishing/meta-graph";
import { stillOf } from "@/lib/analytics/post-media";
import { resolveStorageUrl } from "@/lib/storage/r2";
import { LIVE_TILE_CAP, showsOnGrid, toIgProfile, type IgProfile, type LiveTile } from "@/lib/instagram/grid";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_MS = 5 * 60_000;
/** How many of the newest posts are read to find the ones on the grid (three pages of 100). */
const LIVE_FETCH = 300;
/** A last good list is served this long when Meta fails. */
const STALE_MS = 24 * 60 * 60_000;
interface LiveData {
  live: LiveTile[];
  /** Null when the profile fields could not be read (the posts still show). */
  profile: IgProfile | null;
}
const cache = new Map<string, { at: number } & LiveData>();

async function fetchLive(accountId: string, accessToken: string, lastProfile: IgProfile | null): Promise<LiveData> {
  // Stories, trial Reels and Reels kept to the Reels tab never show on the grid, and an account can post many of them
  // between grid posts, so far more than the cap is fetched to still fill it after they are dropped.
  // A profile failure does not fail the posts: the last good profile (or none) is kept.
  const [media, profile] = await Promise.all([
    listInstagramMedia({ accountId, accessToken, maxItems: LIVE_FETCH }),
    fetchInstagramProfile({ accountId, accessToken }).then(toIgProfile).catch((err: Error) => {
      console.error(`[instagram/grid] account=${accountId}: profile fields failed: ${err.message}`);
      return lastProfile;
    }),
  ]);
  const live = media
    .filter(showsOnGrid)
    .slice(0, LIVE_TILE_CAP)
    .map((m): LiveTile => ({ id: m.id, permalink: m.permalink, imageUrl: m.imageUrl, timestamp: m.timestamp, mediaType: m.mediaType, productType: m.productType }));
  return { live, profile };
}

/** Fresh cache, else Meta (one retry), else the last good list under 24h old. Throws only with nothing to fall back on. */
async function liveFor(brandId: string, accountId: string, accessToken: string): Promise<LiveData> {
  const hit = cache.get(brandId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  try {
    let data: LiveData;
    try {
      data = await fetchLive(accountId, accessToken, hit?.profile ?? null);
    } catch {
      data = await fetchLive(accountId, accessToken, hit?.profile ?? null);
    }
    cache.set(brandId, { at: Date.now(), ...data });
    return data;
  } catch (err) {
    if (hit && Date.now() - hit.at < STALE_MS) {
      console.error(`[instagram/grid] brand=${brandId}: Meta failed, serving list from ${Math.round((Date.now() - hit.at) / 60_000)} min ago: ${(err as Error).message}`);
      return hit;
    }
    throw err;
  }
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
  let profile: IgProfile | null = null;
  let liveError: string | null = null;
  if (!conn || !accountId) liveError = "Instagram isn't connected for this brand.";
  else if (conn.status !== "connected") liveError = "The Instagram connection needs to be reconnected.";
  else {
    try {
      ({ live, profile } = await liveFor(brandId, accountId, conn.accessToken));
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
      .select({ draftId: schema.draftAssets.draftId, role: schema.draftAssets.role, kind: schema.assets.kind, storageUrl: schema.assets.storageUrl, thumbnailUrl: schema.assets.thumbnailUrl })
      .from(schema.draftAssets)
      .innerJoin(schema.assets, eq(schema.assets.id, schema.draftAssets.assetId))
      .where(inArray(schema.draftAssets.draftId, pending.map((p) => p.draftId)))
      .orderBy(asc(schema.draftAssets.slotIndex));
    // The cover picture when the draft has one, else the first attached picture; private r2:// links are swapped for short-lived ones a browser can open.
    const byDraft = new Map<string, typeof rows>();
    for (const r of rows) byDraft.set(r.draftId, [...(byDraft.get(r.draftId) ?? []), r]);
    for (const [draftId, list] of byDraft) {
      const still = stillOf(list.find((r) => r.role === "cover")) ?? list.map((r) => stillOf(r)).find(Boolean);
      if (still) draftThumbs[draftId] = resolveStorageUrl(still);
    }
  }

  return NextResponse.json(
    { data: { username: profile?.username ?? username, profile, live, liveError, draftThumbs }, error: null },
    { headers: { "Cache-Control": "private, max-age=60" } },
  );
});
