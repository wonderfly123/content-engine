/**
 * Instagram accounts a brand has saved: what the "Collab with" search runs over. Re-exported from ./schema.
 * Per brand: one row per (brand, handle), and every read and write is scoped by `brand_id`, so brands never see each
 * other's accounts. Profile fields come from an Instagram Business Discovery lookup and stay null for a personal
 * account. drizzle/0035.
 */
import { integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { brands } from "./schema";

/** Where the account was first saved from. */
export type InstagramAccountSource = "event" | "person" | "past_collab" | "lookup";

export const brandInstagramAccounts = pgTable(
  "brand_instagram_accounts",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    /** Clean username: lowercase, no "@". */
    handle: text().notNull(),
    displayName: text("display_name"),
    pictureUrl: text("picture_url"),
    followers: integer(),
    lookedUpAt: timestamp("looked_up_at", { withTimezone: true }),
    source: text().$type<InstagramAccountSource>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("brand_instagram_accounts_brand_handle_unique").on(t.brandId, t.handle)],
);
