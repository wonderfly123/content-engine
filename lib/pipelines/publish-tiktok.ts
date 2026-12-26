/**
 * What to do next with a TikTok post that is `publishing`. TikTok posts the video by itself once it has the file, so
 * unlike an Instagram container a wrong "it failed, try again" here would put the same video up twice. A post is only
 * sent back to be tried again when TikTok says it was not posted, or when the video never finished uploading.
 *
 * TikTok posts are swept after the Instagram and Facebook ones, with limits of their own: asking about a waiting post
 * is quick, sending a video is not.
 */
import type { Publisher } from "@/lib/publishing";
import { TIKTOK_START_UNCONFIRMED } from "@/lib/publishing/tiktok";
import { tiktokVerifiedPrefix } from "@/lib/publishing/tiktok-auth";

/** Waiting posts asked about in one sweep, and videos sent in one sweep. */
export const TIKTOK_CHECK_LIMIT = 50;
export const TIKTOK_SEND_LIMIT = 3;
/** No TikTok post is started this long into a sweep: the cron stops at 5 minutes, and a video needs time to upload. */
export const TIKTOK_START_BUDGET_MS = 150_000;

const MINUTE = 60_000;
/** No id saved this long after the start: the run stopped before any video was sent. */
const START_LIMIT_MS = 10 * MINUTE;
/** TikTok's upload address works for one hour. */
const UPLOAD_LIMIT_MS = 70 * MINUTE;
/** Still no answer after this long: stop asking, and leave the check to a person. */
const ANSWER_LIMIT_MS = 24 * 60 * MINUTE;

export const TIKTOK_UNCONFIRMED = "TikTok did not confirm this post within a day. Look on the TikTok account before scheduling it again: it may be there.";

export type TikTokStep =
  | { kind: "pending" }
  | { kind: "published"; externalId: string; url: string }
  | { kind: "failed"; reason: string; retry: boolean };

export async function nextTikTokStep(
  post: { brandId: string; externalContainerId: string | null; updatedAt: Date },
  publisher: () => Publisher,
  now: Date,
): Promise<TikTokStep> {
  const age = now.getTime() - post.updatedAt.getTime();
  if (!post.externalContainerId) {
    if (age < START_LIMIT_MS) return { kind: "pending" };
    // With pulling on, TikTok may have started on a post whose id was never saved.
    if (tiktokVerifiedPrefix()) return { kind: "failed", reason: TIKTOK_START_UNCONFIRMED, retry: false };
    return { kind: "failed", reason: "The post stopped before the video was sent to TikTok.", retry: true };
  }
  const unanswered: TikTokStep = age > ANSWER_LIMIT_MS ? { kind: "failed", reason: TIKTOK_UNCONFIRMED, retry: false } : { kind: "pending" };
  try {
    const check = await publisher().checkPublish?.(post.brandId, post.externalContainerId);
    if (check?.state === "published") return { kind: "published", externalId: check.externalId, url: check.url };
    if (check?.state === "failed") return { kind: "failed", reason: check.reason, retry: check.retry };
    if (check?.state === "uploading" && age > UPLOAD_LIMIT_MS) return { kind: "failed", reason: "The video did not finish uploading to TikTok.", retry: true };
    return unanswered;
  } catch (err) {
    // Not reaching TikTok says nothing about the post.
    console.error(`[publish] tiktok status brand=${post.brandId}: ${(err as Error).message}`);
    return unanswered;
  }
}
