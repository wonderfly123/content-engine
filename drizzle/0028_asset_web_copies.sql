-- A small web-playable copy of each library video, made on demand by the Cloudflare render container for the Reels
-- clip editor (lib/assets/web-copy.ts): the editor plays a cut in the browser from these copies, never from the
-- camera originals. Hand-written to match `assets` in lib/db/schema.ts. Additive: new columns with a default or nulls
-- and one unique index. Existing assets start as 'none' (no copy). Safe to run again. Not yet applied to production.
--
-- web_copy_status: 'none' (never asked), 'pending' (a proxy job is in flight: web_copy_job_id names it), 'ready'
--                  (web_copy_key holds the copy) or 'failed' (web_copy_error says why).
-- The copies do not count against the workspace's storage allowance (lib/limits/storage.ts): they are derived from
-- the original and can be made again.

ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "web_copy_key" text;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "web_copy_status" text DEFAULT 'none' NOT NULL;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "web_copy_job_id" text;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "web_copy_requested_at" timestamp with time zone;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "web_copy_error" text;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "web_copy_size_bytes" integer;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "web_copy_compute_seconds" real;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assets_web_copy_status_check') THEN
    ALTER TABLE "assets" ADD CONSTRAINT "assets_web_copy_status_check" CHECK ("web_copy_status" IN ('none', 'pending', 'ready', 'failed'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "assets_web_copy_job_unique" ON "assets" ("web_copy_job_id");
