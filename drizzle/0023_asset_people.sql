-- People who appear in a brand's footage (Assets > People), and which assets each one is tagged in. Tagged by hand;
-- separate from assets.tags and from the AI tagger, which never names a person. Hand-written to match `brandPeople` and
-- `assetPeople` in lib/db/schema-people.ts. Additive: two new tables and their indexes. Safe to run again.
-- `photo` is a face photo as r2://<key> (ws/<workspace>/people/<person>/<uuid>.jpg, lib/storage/keys.ts), or null.
-- A tag links an asset and a person of the same brand; lib/assets/people.ts checks that before every insert.
-- Not yet applied to production.

CREATE TABLE IF NOT EXISTS "brand_people" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "photo" text,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "brand_people_brand_name_unique" ON "brand_people" ("brand_id", lower("name"));

CREATE TABLE IF NOT EXISTS "asset_people" (
  "asset_id" uuid NOT NULL REFERENCES "assets"("id") ON DELETE CASCADE,
  "person_id" uuid NOT NULL REFERENCES "brand_people"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "added_by" uuid,
  CONSTRAINT "asset_people_pk" PRIMARY KEY ("asset_id", "person_id")
);

CREATE INDEX IF NOT EXISTS "asset_people_person_idx" ON "asset_people" ("person_id");

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "brand_people" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "asset_people" ENABLE ROW LEVEL SECURITY;
