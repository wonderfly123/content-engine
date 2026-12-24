/**
 * Inspiration (lib/inspiration): outside Instagram creators a brand watches, and their reels with public numbers.
 * Re-exported from ./schema. One row per brand, scoped by `brand_id`. drizzle/0039.
 */
import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { competitorPlatformEnum } from "./enums";
import { brands } from "./schema";

export type InspirationStatus = "suggested" | "approved";

const brandId = () =>
  uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" });
const time = (name: string) => timestamp(name, { withTimezone: true });

export const inspirationAccounts = pgTable(
  "inspiration_accounts",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: brandId(),
    handle: text().notNull(),
    platform: competitorPlatformEnum().notNull(),
    url: text(),
    notes: text(),
    pullWindowDays: integer("pull_window_days").notNull().default(90),
    lastScrapedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    status: text().$type<InspirationStatus>().notNull().default("approved"),
    displayName: text("display_name"),
    pictureUrl: text("picture_url"),
    followers: integer(),
    /** Why the last fetch failed, in plain words; null after a good one. */
    lastError: text("last_error"),
    /** "claude" when the connector added it. */
    suggestedBy: text("suggested_by"),
  },
  (t) => [uniqueIndex("inspiration_accounts_brand_platform_handle_unique").on(t.brandId, t.platform, sql`(lower(${t.handle}))`)],
);

export const inspirationReels = pgTable(
  "inspiration_reels",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: brandId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => inspirationAccounts.id, { onDelete: "cascade" }),
    igMediaId: text("ig_media_id").notNull(),
    permalink: text(),
    caption: text(),
    mediaType: text("media_type"),
    mediaProductType: text("media_product_type"),
    thumbnailUrl: text("thumbnail_url"),
    mediaUrl: text("media_url"),
    viewCount: integer("view_count"),
    likeCount: integer("like_count"),
    commentsCount: integer("comments_count"),
    postedAt: time("posted_at"),
    fetchedAt: time("fetched_at").defaultNow().notNull(),
    createdAt: time("created_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("inspiration_reels_account_media_unique").on(t.accountId, t.igMediaId),
    index("inspiration_reels_brand_posted_idx").on(t.brandId, t.postedAt.desc()),
  ],
);
