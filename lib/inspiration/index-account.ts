/** Fetches one inspiration account through the brand's Instagram connection and stores what comes back. */
import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { channelConnections, inspirationAccounts, inspirationReels } from "@/lib/db/schema";
import type { FetchLike } from "@/lib/publishing/business-discovery";
import { fetchCreatorMedia, type CreatorMedia, type CreatorMediaResult } from "./discovery";

export const NO_CONNECTION = "This brand has no connected Instagram account. Connect one, then refresh.";

export type InspirationAccountRow = typeof inspirationAccounts.$inferSelect;

export interface IndexOutcome {
  ok: boolean;
  /** Reels kept from this fetch. */
  reels: number;
  error: string | null;
}

/** Looks a username up with the brand's own token. A brand with no connection fails with reason "auth". */
export async function fetchForBrand(brandId: string, handle: string, fetchImpl?: FetchLike): Promise<CreatorMediaResult> {
  const [conn] = await db.select().from(channelConnections).where(and(eq(channelConnections.brandId, brandId), eq(channelConnections.channel, "instagram"))).limit(1);
  const igUserId = conn?.status === "connected" ? ((conn.metaJson as { igBusinessId?: string } | null)?.igBusinessId ?? conn.externalAccountId) : null;
  if (!conn || !igUserId) return { ok: false, reason: "auth", message: NO_CONNECTION };
  return fetchCreatorMedia({ igUserId, accessToken: conn.accessToken, handle }, fetchImpl);
}

/** Saves a good fetch: the account's profile, and its reels inside the pull window. Answers how many were kept. */
export async function storeCreatorMedia(account: InspirationAccountRow, data: CreatorMedia, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - account.pullWindowDays * 24 * 60 * 60 * 1000);
  const kept = [...new Map(data.reels.filter((r) => !r.postedAt || r.postedAt >= cutoff).map((r) => [r.igMediaId, r])).values()];
  await db.delete(inspirationReels).where(and(eq(inspirationReels.accountId, account.id), lt(inspirationReels.postedAt, cutoff)));
  if (kept.length) {
    const fresh = (column: string) => sql.raw(`excluded.${column}`);
    // A fetch can come back without the file links (Instagram omits them now and then): keep the ones already stored.
    const freshOrStored = (column: string) => sql.raw(`coalesce(excluded.${column}, inspiration_reels.${column})`);
    await db
      .insert(inspirationReels)
      .values(kept.map((r) => ({ ...r, brandId: account.brandId, accountId: account.id, fetchedAt: now })))
      .onConflictDoUpdate({
        target: [inspirationReels.accountId, inspirationReels.igMediaId],
        set: {
          permalink: fresh("permalink"),
          caption: fresh("caption"),
          mediaType: fresh("media_type"),
          mediaProductType: fresh("media_product_type"),
          thumbnailUrl: freshOrStored("thumbnail_url"),
          mediaUrl: freshOrStored("media_url"),
          viewCount: fresh("view_count"),
          likeCount: fresh("like_count"),
          commentsCount: fresh("comments_count"),
          postedAt: fresh("posted_at"),
          fetchedAt: now,
        },
      });
  }
  await db
    .update(inspirationAccounts)
    .set({ displayName: data.account.displayName, pictureUrl: data.account.pictureUrl, followers: data.account.followers, lastScrapedAt: now, lastError: null })
    .where(eq(inspirationAccounts.id, account.id));
  return kept.length;
}

/** Re-reads one account. A failure is written on the account (`lastError`), not thrown. */
export async function indexInspirationAccount(accountId: string, fetchImpl?: FetchLike): Promise<IndexOutcome> {
  const [account] = await db.select().from(inspirationAccounts).where(eq(inspirationAccounts.id, accountId)).limit(1);
  if (!account) return { ok: false, reels: 0, error: "That account was not found." };
  const result = await fetchForBrand(account.brandId, account.handle, fetchImpl);
  if (!result.ok) {
    await db.update(inspirationAccounts).set({ lastError: result.message }).where(eq(inspirationAccounts.id, accountId));
    return { ok: false, reels: 0, error: result.message };
  }
  return { ok: true, reels: await storeCreatorMedia(account, result), error: null };
}
