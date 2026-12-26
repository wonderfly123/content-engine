/**
 * Posting one reply, shared by the worker and by a brand admin's Send. The live thread is read first, so a comment the
 * brand has already answered (by hand, or by an earlier try that did arrive) is never answered twice. Server only.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { instagramCommentReplies } from "@/lib/db/schema";
import { isFromAccount, type InstagramAccount } from "./account";
import { getCommentThread, getMediaContext, InstagramReplyError, sendCommentReply, type CommentThread, type GraphFailure } from "./graph";

export type ReplyRow = typeof instagramCommentReplies.$inferSelect;

export const ALREADY_ANSWERED = "Already answered.";
export const DELETED = "The comment was deleted.";

export async function updateReply(id: string, set: Partial<typeof instagramCommentReplies.$inferInsert>, now: Date = new Date()): Promise<void> {
  await db
    .update(instagramCommentReplies)
    .set({ ...set, updatedAt: now })
    .where(eq(instagramCommentReplies.id, id));
}

export interface LiveComment {
  thread: CommentThread;
  caption: string;
  /** The brand's own reply under the comment, when there is one. */
  ownReply: CommentThread["replies"][number] | null;
  /** Whether the comment itself is the brand's. */
  ownComment: boolean;
}

/** The comment as Instagram has it now. Throws InstagramReplyError; a post that cannot be read only costs the caption. */
export async function readLiveComment(row: Pick<ReplyRow, "commentId" | "mediaId">, account: InstagramAccount): Promise<LiveComment> {
  const thread = await getCommentThread({ commentId: row.commentId, accessToken: account.accessToken });
  const media = row.mediaId ? await getMediaContext({ mediaId: row.mediaId, accessToken: account.accessToken }).catch(() => null) : null;
  return {
    thread,
    caption: media?.caption ?? "",
    ownReply: thread.replies.find((r) => isFromAccount(r, account, media?.username)) ?? null,
    ownComment: isFromAccount(thread, account, media?.username),
  };
}

export type Delivery = { kind: "sent"; replyCommentId: string } | { kind: "answered" } | { kind: GraphFailure; message: string };

/** Checks the live thread, then posts. Never throws for an Instagram refusal. */
export async function deliverReply(row: Pick<ReplyRow, "commentId" | "mediaId">, text: string, account: InstagramAccount): Promise<Delivery> {
  try {
    const live = await readLiveComment(row, account);
    // The same words already there, from the brand: an earlier try of ours did arrive.
    if (live.ownReply) return live.ownReply.text.trim() === text.trim() ? { kind: "sent", replyCommentId: live.ownReply.id } : { kind: "answered" };
    return { kind: "sent", replyCommentId: await sendCommentReply({ commentId: row.commentId, message: text, accessToken: account.accessToken }) };
  } catch (err) {
    if (err instanceof InstagramReplyError) return { kind: err.kind, message: err.message };
    throw err;
  }
}
