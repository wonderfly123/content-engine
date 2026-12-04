-- More than one reference photo per person (Assets > People). Hand-written to match `brandPeoplePhotos` in
-- lib/db/schema-people.ts. Additive: one new table and one index. Safe to run again. Not yet applied to production.
-- `brand_people.photo` stays the main photo shown on cards; this table holds the extra ones (up to 8 photos in all,
-- checked by lib/assets/people-photos.ts). The face matcher compares footage to all of a person's photos.
-- photo: r2://<key> (ws/<workspace>/people/<person>/<uuid>.jpg, lib/storage/keys.ts).
-- source: 'upload' (added in the app) or 'confirmed' (reserved for a face taken from a tag a person confirmed).
-- asset_id: the asset a 'confirmed' photo came from; set null when that asset is deleted.

CREATE TABLE IF NOT EXISTS "brand_people_photos" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "person_id" uuid NOT NULL REFERENCES "brand_people"("id") ON DELETE CASCADE,
  "photo" text NOT NULL,
  "source" text DEFAULT 'upload' NOT NULL,
  "asset_id" uuid REFERENCES "assets"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'brand_people_photos_source_check') THEN
    ALTER TABLE "brand_people_photos" ADD CONSTRAINT "brand_people_photos_source_check" CHECK ("source" IN ('upload', 'confirmed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "brand_people_photos_person_idx" ON "brand_people_photos" ("person_id");

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "brand_people_photos" ENABLE ROW LEVEL SECURITY;
