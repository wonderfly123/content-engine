/**
 * The safety net for webhook deliveries that never arrive: reads recent comments from Instagram for brands with replies
 * on and saves the missing ones to instagram_comment_events, where the worker picks them up. Server only.
 */
import { listInstagramComments, listInstagramMediaCommentCounts } from "@/lib/analytics/instagram-engagement";
import { db } from "@/lib/db";
import { instagramCommentEvents } from "@/lib/db/schema";
import { instagramAccount, isFromAccount, type InstagramAccount } from "./account";
import { DAY_MS } from "./ingest";
import { enabledBrands, instagramBlocker, settingsOf } from "./settings";

const POST_AGE_MS = 14 * DAY_MS;
const POSTS_PER_BRAND = 10;
const COMMENTS_PER_POST = 50;

export interface SweepCounts {
  brands: number;
  posts: number;
  /** Comments the webhook had not delivered. */
  comments: number;
  failed: number;
}

/** An error message with any URL or token taken out, fit to log. */
const safeMessage = (err: unknown): string =>
  (err instanceof Error ? err.message : "unknown error").replace(/https?:\/\/\S+/g, "[url]").replace(/access_token=\S+/g, "[token]").slice(0, 200);

async function sweepBrand(brandId: string, account: InstagramAccount, enabledAt: number, now: number, counts: SweepCounts): Promise<void> {
  const media = await listInstagramMediaCommentCounts({ accountId: account.accountId, accessToken: account.accessToken, limit: 25 });
  const posts = media
    .filter((m) => m.commentsCount > 0 && Date.parse(m.timestamp) >= now - POST_AGE_MS)
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, POSTS_PER_BRAND);
  for (const post of posts) {
    const comments = await listInstagramComments({ mediaId: post.id, accessToken: account.accessToken, maxItems: COMMENTS_PER_POST });
    counts.posts++;
    const rows = comments.flatMap((c) => {
      const at = Date.parse(c.timestamp);
      if (!(at > enabledAt && at >= now - DAY_MS)) return [];
      if (c.replies.some((r) => isFromAccount(r, account))) return [];
      return [
        {
          brandId,
          igAccountId: account.accountId,
          commentId: c.id,
          mediaId: post.id,
          fromId: c.fromId ?? null,
          fromUsername: c.username || null,
          text: c.text.replaceAll("\u0000", ""),
          fromUs: isFromAccount(c, account),
          // When it was written, not when we found it, so an old comment never counts as new.
          receivedAt: new Date(at),
        },
      ];
    });
    if (!rows.length) continue;
    const added = await db.insert(instagramCommentEvents).values(rows).onConflictDoNothing().returning({ id: instagramCommentEvents.id });
    counts.comments += added.length;
  }
}

export async function sweepComments(options: { now?: Date; deadlineMs?: number } = {}): Promise<SweepCounts> {
  const counts: SweepCounts = { brands: 0, posts: 0, comments: 0, failed: 0 };
  if (process.env.COMMENT_REPLIES_DISABLED === "1") return counts;
  const now = (options.now ?? new Date()).getTime();
  const stopAt = Date.now() + (options.deadlineMs ?? Infinity);
  // Shuffled, so a run that runs out of time does not always leave the same brands for last.
  const brands = (await enabledBrands()).sort(() => Math.random() - 0.5);
  for (const brand of brands) {
    if (Date.now() >= stopAt) break;
    const enabledAt = Date.parse(settingsOf(brand).enabledAt ?? "");
    if (Number.isNaN(enabledAt)) continue;
    try {
      const account = await instagramAccount(brand.id);
      if (!account || instagramBlocker(account, brand.workspaceId)) continue;
      counts.brands++;
      await sweepBrand(brand.id, account, enabledAt, now, counts);
    } catch (err) {
      counts.failed++;
      console.error("comment sweep could not read a brand:", safeMessage(err));
    }
  }
  return counts;
}
