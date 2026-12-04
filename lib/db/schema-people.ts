/**
 * People who appear in a brand's footage (Assets > People) and the assets each one is in. Re-exported from ./schema.
 * Not workspace members: those are `workspace_members` (Settings > People). Never named by the AI tagger, and kept
 * apart from `assets.tags`. A tag is made by hand (`source` person) or by the face matcher (`source` auto,
 * scripts/people-backfill.ts); only `status` tagged counts anywhere.
 *
 * Separation: a person belongs to one brand (`brand_id`). A tag (`asset_people`) has no brand of its own: it joins an
 * asset and a person, and lib/assets/people.ts only ever inserts one when both belong to the brand the caller was
 * checked against. Routes reach a person with `requireOwned(brandPeople, id)`. drizzle/0023 and 0025.
 */
import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { TimeRange } from "@/lib/assets/people-ranges";
import { assets, brands } from "./schema";

export const brandPeople = pgTable(
  "brand_people",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** A face photo as r2://<key> (lib/storage/keys.ts buildPersonPhotoKey), or null for initials. */
    photo: text(),
    /** When the photo was last set or cleared: assets the matcher looked at before this are looked at again. */
    photoUpdatedAt: timestamp("photo_updated_at", { withTimezone: true }),
    notes: text(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("brand_people_brand_name_unique").on(t.brandId, sql`lower(${t.name})`)],
);

/** Who made the tag: a person in the app (or the connector), or the face matcher. */
export type AssetPersonSource = "person" | "auto";
/** tagged counts everywhere; suggested waits for a person to confirm; rejected was taken off by hand and never comes back. */
export type AssetPersonStatus = "tagged" | "suggested" | "rejected";

export const assetPeople = pgTable(
  "asset_people",
  {
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    personId: uuid("person_id")
      .notNull()
      .references(() => brandPeople.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /** Supabase auth user id of whoever tagged it; null when unknown or made by the matcher. */
    addedBy: uuid("added_by"),
    source: text().$type<AssetPersonSource>().notNull().default("person"),
    status: text().$type<AssetPersonStatus>().notNull().default("tagged"),
    /** The matcher's best cosine similarity to the person's photo; null for a hand tag it never looked at. */
    confidence: real(),
    /** Videos: when the person is on screen, in seconds (lib/assets/people-ranges.ts). */
    ranges: jsonb().$type<TimeRange[]>(),
    secondsOnScreen: real("seconds_on_screen"),
    /** When the matcher last wrote this row. */
    matchedAt: timestamp("matched_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "asset_people_pk", columns: [t.assetId, t.personId] }),
    index("asset_people_person_idx").on(t.personId),
    index("asset_people_person_status_idx").on(t.personId, t.status),
  ],
);
