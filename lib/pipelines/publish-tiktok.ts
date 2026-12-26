/**
 * What to do next with a TikTok post that is `publishing`. TikTok posts the video by itself once it has the file, so
 * unlike an Instagram container a wrong "it failed, try again" here would put the same video up twice. A post is only
 * sent back to be tried again when TikTok says it was not posted, or when the video never finished uploading.
 */
import type { Publisher } from "@/lib/publishing";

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
  if (!post.externalContainerId) return age < START_LIMIT_MS ? { kind: "pending" } : { kind: "failed", reason: "The post stopped before the video was sent to TikTok.", retry: true };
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
