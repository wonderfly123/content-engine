-- People found by the face matcher (scripts/people-match, scripts/people-backfill.ts) as well as tagged by hand.
-- Hand-written to match `assetPeople`, `brandPeople` and `assets` in lib/db/schema-people.ts and schema.ts.
-- Additive: new columns with defaults or nulls, two checks and one index. Existing tags become source 'person', status
-- 'tagged', exactly what they are today. Safe to run again. Not yet applied to production.
--
-- source: 'person' (made in the app or the connector) or 'auto' (the matcher). A hand tag is never changed by the matcher.
-- status: 'tagged' (counts everywhere), 'suggested' (a close match for a person to confirm), 'rejected' (taken off by
--         hand: kept so the matcher never adds it back).
-- ranges: videos only, [{ "start": seconds, "end": seconds }] when the person is on screen.

ALTER TABLE "asset_people" ADD COLUMN IF NOT EXISTS "source" text DEFAULT 'person' NOT NULL;
ALTER TABLE "asset_people" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'tagged' NOT NULL;
ALTER TABLE "asset_people" ADD COLUMN IF NOT EXISTS "confidence" real;
ALTER TABLE "asset_people" ADD COLUMN IF NOT EXISTS "ranges" jsonb;
ALTER TABLE "asset_people" ADD COLUMN IF NOT EXISTS "seconds_on_screen" real;
ALTER TABLE "asset_people" ADD COLUMN IF NOT EXISTS "matched_at" timestamp with time zone;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_people_source_check') THEN
    ALTER TABLE "asset_people" ADD CONSTRAINT "asset_people_source_check" CHECK ("source" IN ('person', 'auto'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_people_status_check') THEN
    ALTER TABLE "asset_people" ADD CONSTRAINT "asset_people_status_check" CHECK ("status" IN ('tagged', 'suggested', 'rejected'));
  END IF;
END $$;

-- Counts, the library's person filter and the connector read tagged rows of one person.
CREATE INDEX IF NOT EXISTS "asset_people_person_status_idx" ON "asset_people" ("person_id", "status");

-- When a person's photo last changed: assets the matcher looked at before then are looked at again. Existing photos
-- count from when the person was added.
ALTER TABLE "brand_people" ADD COLUMN IF NOT EXISTS "photo_updated_at" timestamp with time zone;
UPDATE "brand_people" SET "photo_updated_at" = "created_at" WHERE "photo" IS NOT NULL AND "photo_updated_at" IS NULL;

-- When the matcher last looked at an asset, whether or not it found anyone (so a re-run can skip it).
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "people_matched_at" timestamp with time zone;
