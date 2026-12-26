/**
 * Instagram comments, mentions and story insights as Meta pushes them to the webhook (app/api/webhooks/instagram).
 * Re-exported from ./schema. Comment replies reads the comments
 * (lib/comment-replies), and its sweep adds any recent comment whose delivery never arrived; nothing else is backfilled. One row per brand, scoped
 * by `brand_id`. drizzle/0038.
 */
import { sql } from "drizzle-orm";
import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { brands } from "./schema";

const brandId = () =>
  uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" });
const receivedAt = () => timestamp("received_at", { withTimezone: true }).notNull();
const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();

export const instagramCommentEvents = pgTable(
  "instagram_comment_events",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: brandId(),
    /** The brand's Instagram account id the comment arrived on. */
    igAccountId: text("ig_account_id").notNull(),
    commentId: text("comment_id").notNull(),
    mediaId: text("media_id"),
    mediaProductType: text("media_product_type"),
    parentCommentId: text("parent_comment_id"),
    fromId: text("from_id"),
    fromUsername: text("from_username"),
    text: text().notNull().default(""),
    fromUs: boolean("from_us").notNull(),
    receivedAt: receivedAt(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("instagram_comment_events_brand_comment_unique").on(t.brandId, t.commentId),
    index("instagram_comment_events_brand_received_idx").on(t.brandId, t.receivedAt),
  ],
);

export const instagramMentions = pgTable(
  "instagram_mentions",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: brandId(),
    igAccountId: text("ig_account_id").notNull(),
    mediaId: text("media_id").notNull(),
    /** Null when the mention is not in a comment. */
    commentId: text("comment_id"),
    receivedAt: receivedAt(),
    createdAt: createdAt(),
  },
  // coalesce: a plain unique index treats two nulls as different rows.
  (t) => [uniqueIndex("instagram_mentions_brand_media_comment_unique").on(t.brandId, t.mediaId, sql`coalesce(${t.commentId}, '')`)],
);

export const instagramStoryInsights = pgTable(
  "instagram_story_insights",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: brandId(),
    igAccountId: text("ig_account_id").notNull(),
    mediaId: text("media_id").notNull(),
    impressions: integer(),
    reach: integer(),
    tapsForward: integer("taps_forward"),
    tapsBack: integer("taps_back"),
    exits: integer(),
    replies: integer(),
    receivedAt: receivedAt(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("instagram_story_insights_brand_media_unique").on(t.brandId, t.mediaId)],
);
