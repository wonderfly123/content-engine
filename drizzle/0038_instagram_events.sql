-- Instagram comments, mentions and story insights received on the Meta webhook. Hand-written to match
-- `instagramCommentEvents`, `instagramMentions` and `instagramStoryInsights` in lib/db/schema-instagram-events.ts.
-- Additive: three new tables. Safe to run again.
--
-- instagram_comment_events: one row per brand and comment. A redelivered webhook stores a comment once.
-- instagram_mentions: one row per brand, media and comment (no comment counts as one of its own).
-- instagram_story_insights: one row per brand and story. A later delivery overwrites the numbers.

CREATE TABLE IF NOT EXISTS "instagram_comment_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "ig_account_id" text NOT NULL,
  "comment_id" text NOT NULL,
  "media_id" text,
  "media_product_type" text,
  "parent_comment_id" text,
  "from_id" text,
  "from_username" text,
  "text" text DEFAULT '' NOT NULL,
  "from_us" boolean NOT NULL,
  "received_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "instagram_comment_events_brand_comment_unique" ON "instagram_comment_events" ("brand_id", "comment_id");
CREATE INDEX IF NOT EXISTS "instagram_comment_events_brand_received_idx" ON "instagram_comment_events" ("brand_id", "received_at");

CREATE TABLE IF NOT EXISTS "instagram_mentions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "ig_account_id" text NOT NULL,
  "media_id" text NOT NULL,
  "comment_id" text,
  "received_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "instagram_mentions_brand_media_comment_unique" ON "instagram_mentions" ("brand_id", "media_id", (coalesce("comment_id", '')));

CREATE TABLE IF NOT EXISTS "instagram_story_insights" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "ig_account_id" text NOT NULL,
  "media_id" text NOT NULL,
  "impressions" integer,
  "reach" integer,
  "taps_forward" integer,
  "taps_back" integer,
  "exits" integer,
  "replies" integer,
  "received_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "instagram_story_insights_brand_media_unique" ON "instagram_story_insights" ("brand_id", "media_id");

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "instagram_comment_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "instagram_mentions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "instagram_story_insights" ENABLE ROW LEVEL SECURITY;
