-- Rich AI tagging, events and bulk import for the Assets library
-- (lib/assets/tagging.ts, lib/assets/events.ts, scripts/import-library.ts).
-- Hand-written to match `assets` and `asset_events` in lib/db/schema.ts. Additive: new nullable columns, one new
-- column with a default, one new table, indexes, and a harmless backfill of `orientation`. No existing value changes.
-- Safe to run again. NOT yet applied to production.

-- "Logo" joins video, image, audio and graphic as an asset type. Its own statement, and nothing below uses the new
-- value (a new enum value cannot be used in the transaction that adds it).
ALTER TYPE "asset_kind" ADD VALUE IF NOT EXISTS 'logo';--> statement-breakpoint

-- Events are first-class: their name and month live here and nowhere else (assets join to this table).
CREATE TABLE IF NOT EXISTS "asset_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "event_date" date,
  "month" text,
  "client" text,
  "event_type" text,
  "usage_rights" text,
  "notes" text,
  "edited_fields" text[] DEFAULT '{}' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "asset_events_brand_name_unique" ON "asset_events" ("brand_id", lower("name"));--> statement-breakpoint

ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "event_id" uuid REFERENCES "asset_events"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "orientation" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "captured_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "capture_source" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "section" text DEFAULT 'events' NOT NULL;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "picked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "usability_status" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "usability_score" integer;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "source_path" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "tagged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "ai_json" jsonb;--> statement-breakpoint

-- One asset per brand and imported path (many rows may have no path: NULLs never collide). This is what makes the importer re-runnable.
CREATE UNIQUE INDEX IF NOT EXISTS "assets_brand_source_path_unique" ON "assets" ("brand_id", "source_path");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assets_brand_event_idx" ON "assets" ("brand_id", "event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assets_brand_captured_idx" ON "assets" ("brand_id", "captured_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assets_tags_gin_idx" ON "assets" USING gin ("tags");--> statement-breakpoint

-- Orientation for what is already in the library (in-app uploads that know their size); rows without a size stay null.
-- Square = within 3% of equal sides, as lib/assets/vocab.ts orientationOf.
UPDATE "assets" SET "orientation" = CASE
  WHEN abs("width" - "height")::float / greatest("width", "height") <= 0.03 THEN 'square'
  WHEN "height" > "width" THEN 'vertical'
  ELSE 'horizontal' END
WHERE "orientation" IS NULL AND "width" > 0 AND "height" > 0;
