-- Inspiration: outside Instagram creators and their reels. Hand-written to match `inspirationAccounts` and
-- `inspirationReels` in lib/db/schema-inspiration.ts. Additive: new columns and one new table. Safe to run again.
--
-- inspiration_accounts: one row per brand, platform and username (any case). status is 'suggested' or 'approved'.
-- inspiration_reels: one row per creator and Instagram media. A later fetch overwrites the numbers.

ALTER TABLE "inspiration_accounts" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'approved' NOT NULL;
ALTER TABLE "inspiration_accounts" ADD COLUMN IF NOT EXISTS "display_name" text;
ALTER TABLE "inspiration_accounts" ADD COLUMN IF NOT EXISTS "picture_url" text;
ALTER TABLE "inspiration_accounts" ADD COLUMN IF NOT EXISTS "followers" integer;
ALTER TABLE "inspiration_accounts" ADD COLUMN IF NOT EXISTS "last_error" text;
ALTER TABLE "inspiration_accounts" ADD COLUMN IF NOT EXISTS "suggested_by" text;
ALTER TABLE "inspiration_accounts" ALTER COLUMN "pull_window_days" SET DEFAULT 90;

CREATE UNIQUE INDEX IF NOT EXISTS "inspiration_accounts_brand_platform_handle_unique" ON "inspiration_accounts" ("brand_id", "platform", (lower("handle")));

CREATE TABLE IF NOT EXISTS "inspiration_reels" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "account_id" uuid NOT NULL REFERENCES "inspiration_accounts"("id") ON DELETE CASCADE,
  "ig_media_id" text NOT NULL,
  "permalink" text,
  "caption" text,
  "media_type" text,
  "media_product_type" text,
  "thumbnail_url" text,
  "media_url" text,
  "view_count" integer,
  "like_count" integer,
  "comments_count" integer,
  "posted_at" timestamp with time zone,
  "fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "inspiration_reels_account_media_unique" ON "inspiration_reels" ("account_id", "ig_media_id");
CREATE INDEX IF NOT EXISTS "inspiration_reels_brand_posted_idx" ON "inspiration_reels" ("brand_id", "posted_at" DESC);

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "inspiration_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "inspiration_reels" ENABLE ROW LEVEL SECURITY;
