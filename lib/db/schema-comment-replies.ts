/**
 * One row per Instagram comment Nekter is answering for a brand (lib/comment-replies), with how it ended.
 * Re-exported from ./schema. Instagram comment ids are global, so `comment_id` is unique on its own: that index is what
 * makes sure a comment gets at most one reply, even when two brands are connected to one account. drizzle/0040.
 */
import { index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { ReplyStatus } from "../comment-replies/types";
import { brands } from "./schema";

/** `deciding` and `sending` are claims held by a running worker; the API shows them as pending and queued. */
export type StoredReplyStatus = ReplyStatus | "deciding" | "sending";

const at = (name: string) => timestamp(name, { withTimezone: true });

export const instagramCommentReplies = pgTable(
  "instagram_comment_replies",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    /** The brand's Instagram account id the comment arrived on. */
    igAccountId: text("ig_account_id").notNull(),
    commentId: text("comment_id").notNull(),
    mediaId: text("media_id"),
    fromId: text("from_id"),
    fromUsername: text("from_username"),
    commentText: text("comment_text").notNull().default(""),
    /** When the comment arrived. */
    commentAt: at("comment_at").notNull(),
    status: text().$type<StoredReplyStatus>().notNull().default("pending"),
    reason: text(),
    /** The reply exactly as the model wrote it; never changed afterwards. */
    draftText: text("draft_text"),
    /** The reply as it stands, or as sent. */
    replyText: text("reply_text"),
    replyCommentId: text("reply_comment_id"),
    /** Queued: not posted before this. Pending: not read again before this. */
    sendAfter: at("send_after"),
    attempts: integer().notNull().default(0),
    model: text(),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    decidedAt: at("decided_at"),
    sentAt: at("sent_at"),
    /** Null when Nekter sent it, else the user id of the admin who did. */
    sentBy: text("sent_by"),
    createdAt: at("created_at").defaultNow().notNull(),
    updatedAt: at("updated_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("instagram_comment_replies_comment_unique").on(t.commentId),
    index("instagram_comment_replies_brand_comment_at_idx").on(t.brandId, t.commentAt.desc()),
    index("instagram_comment_replies_status_send_after_idx").on(t.status, t.sendAfter),
  ],
);
