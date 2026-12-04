/**
 * People who appear in a brand's footage (Assets > People) and the assets each one is tagged in. Re-exported from ./schema.
 * Not workspace members: those are `workspace_members` (Settings > People). Tagged by hand, never by the AI tagger, and
 * kept apart from `assets.tags`.
 *
 * Separation: a person belongs to one brand (`brand_id`). A tag (`asset_people`) has no brand of its own: it joins an
 * asset and a person, and lib/assets/people.ts only ever inserts one when both belong to the brand the caller was
 * checked against. Routes reach a person with `requireOwned(brandPeople, id)`. drizzle/0023_asset_people.sql.
 */
import { sql } from "drizzle-orm";
import { index, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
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
    notes: text(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("brand_people_brand_name_unique").on(t.brandId, sql`lower(${t.name})`)],
);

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
    /** Supabase auth user id of whoever tagged it; null when unknown. */
    addedBy: uuid("added_by"),
  },
  (t) => [primaryKey({ name: "asset_people_pk", columns: [t.assetId, t.personId] }), index("asset_people_person_idx").on(t.personId)],
);
