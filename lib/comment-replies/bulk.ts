/** A brand admin's "Send selected" and "Send all": drafted replies posted one at a time. Server only; callers check access first. */
import { and, asc, count, eq, inArray, lte, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { instagramCommentReplies as replies } from "@/lib/db/schema";
import { instagramAccount } from "./account";
import { READY, ReplyActionError, sendReplyNow } from "./admin";
import { brandRow, instagramBlocker } from "./settings";
import { BULK_MAX, type CommentReplyActivity, type CommentReplyBulkResponse, type CommentReplyBulkResult } from "./types";

/** No new reply is started after this long, so the request answers before the function is cut off. */
export const BULK_DEADLINE_MS = 45_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHANGED = "This comment can no longer be changed.";

export interface BulkSendArgs {
  brandId: string;
  userId: string;
  /** The replies to post. Without it, every drafted reply of the brand. */
  ids?: string[];
  /** Without ids: only drafts written by this time, the ones the person was shown. */
  until?: Date;
  deadlineMs?: number;
}

function resultOf(a: CommentReplyActivity): CommentReplyBulkResult {
  if (a.status === "sent") return { id: a.id, status: "sent" };
  return { id: a.id, status: a.status === "failed" ? "failed" : "skipped", error: a.reason ?? CHANGED };
}

export async function sendDrafts({ brandId, userId, ids, until, deadlineMs = BULK_DEADLINE_MS }: BulkSendArgs): Promise<CommentReplyBulkResponse> {
  const stopAt = Date.now() + deadlineMs;
  // Checked once, up front: otherwise every row would be refused and "all" would never get to 0.
  const [brand, account] = await Promise.all([brandRow(brandId), instagramAccount(brandId)]);
  if (!brand) throw new ReplyActionError("Not found.", 404);
  const blocker = instagramBlocker(account, brand.workspaceId);
  if (blocker) throw new ReplyActionError(blocker, 409);

  const mine = eq(replies.brandId, brandId);
  const drafts: SQL | undefined = and(mine, READY, until ? lte(sql`coalesce(${replies.decidedAt}, ${replies.createdAt})`, until.toISOString()) : undefined);
  const wanted = ids?.filter((id) => UUID.test(id));
  // Oldest comment first. Named ids that are not this brand's are not found, so they are ignored.
  const rows =
    wanted && !wanted.length
      ? []
      : await db
          .select({ id: replies.id })
          .from(replies)
          .where(wanted ? and(mine, inArray(replies.id, wanted)) : drafts)
          .orderBy(asc(replies.commentAt), asc(replies.id))
          .limit(BULK_MAX);

  const results: CommentReplyBulkResult[] = [];
  for (const { id } of rows) {
    if (Date.now() >= stopAt) break;
    try {
      results.push(resultOf(await sendReplyNow({ brandId, replyId: id, userId, onlyDrafted: true })));
    } catch (err) {
      if (err instanceof ReplyActionError) {
        results.push({ id, status: "skipped", error: err.message });
      } else {
        // Left as sending if it got that far: the worker checks the thread before trying again.
        console.error("comment replies: a bulk send stopped part way");
        results.push({ id, status: "failed", error: "Something went wrong. Check this comment in a few minutes." });
      }
    }
  }

  const total = (status: CommentReplyBulkResult["status"]) => results.filter((r) => r.status === status).length;
  let remaining = rows.length - results.length;
  if (!ids) {
    const [left] = await db.select({ n: count() }).from(replies).where(drafts);
    remaining = Number(left?.n ?? 0);
  }
  return { results, sent: total("sent"), failed: total("failed"), skipped: total("skipped"), remaining };
}
