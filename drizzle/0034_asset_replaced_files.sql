-- Library originals replaced by a smaller prepared copy (scripts/replace-asset-files.ts, lib/library-replace). One row per
-- swap: the old file (still in R2 until scripts/remove-replaced-originals.ts removes it and sets old_removed_at) and the
-- new one the asset points at. The library import also treats old_md5 as "already in the library", so the original is
-- not imported again. Hand-written to match `assetReplacedFiles` in lib/db/schema-replace.ts. Additive: one new table and
-- three indexes. Safe to run again. Not yet applied to production.
--
-- pictures_status: 'pending' (thumbnail and contact sheet not yet made again from the current file), 'done' or 'failed'.
-- At most one active swap per asset (undone_at null); an undone row stays as history.

CREATE TABLE IF NOT EXISTS "asset_replaced_files" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "asset_id" uuid NOT NULL REFERENCES "assets"("id") ON DELETE CASCADE,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "old_key" text NOT NULL,
  "old_size_bytes" bigint NOT NULL,
  "old_md5" text,
  "old_width" integer,
  "old_height" integer,
  "old_mime_type" text,
  "duration_filled" boolean DEFAULT false NOT NULL,
  "new_key" text NOT NULL,
  "new_size_bytes" bigint NOT NULL,
  "new_md5" text NOT NULL,
  "new_width" integer,
  "new_height" integer,
  "new_mime_type" text,
  "replaced_at" timestamp with time zone DEFAULT now() NOT NULL,
  "replaced_by" text NOT NULL,
  "old_removed_at" timestamp with time zone,
  "undone_at" timestamp with time zone,
  "undone_by" text,
  "web_copy_reset_at" timestamp with time zone,
  "pictures_status" text DEFAULT 'pending' NOT NULL,
  "pictures_error" text,
  "pictures_done_at" timestamp with time zone
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_replaced_files_pictures_status_check') THEN
    ALTER TABLE "asset_replaced_files" ADD CONSTRAINT "asset_replaced_files_pictures_status_check" CHECK ("pictures_status" IN ('pending', 'done', 'failed'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "asset_replaced_files_active_unique" ON "asset_replaced_files" ("asset_id") WHERE "undone_at" IS NULL;
CREATE INDEX IF NOT EXISTS "asset_replaced_files_brand_old_md5_idx" ON "asset_replaced_files" ("brand_id", "old_md5");
CREATE INDEX IF NOT EXISTS "asset_replaced_files_workspace_idx" ON "asset_replaced_files" ("workspace_id");

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "asset_replaced_files" ENABLE ROW LEVEL SECURITY;
