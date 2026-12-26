-- Replies to Instagram comments (lib/comment-replies). Hand-written to match `instagramCommentReplies` in
-- lib/db/schema-comment-replies.ts. Additive: one new table. Safe to run again.
--
-- instagram_comment_replies: one row per comment, across every brand. The unique index on comment_id alone is what
-- makes sure a comment is answered at most once, even when two brands are connected to one Instagram account.

CREATE TABLE IF NOT EXISTS "instagram_comment_replies" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "ig_account_id" text NOT NULL,
  "comment_id" text NOT NULL,
  "media_id" text,
  "from_id" text,
  "from_username" text,
  "comment_text" text DEFAULT '' NOT NULL,
  "comment_at" timestamp with time zone NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "reason" text,
  "draft_text" text,
  "reply_text" text,
  "reply_comment_id" text,
  "send_after" timestamp with time zone,
  "attempts" integer DEFAULT 0 NOT NULL,
  "model" text,
  "input_tokens" integer,
  "output_tokens" integer,
  "decided_at" timestamp with time zone,
  "sent_at" timestamp with time zone,
  "sent_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "instagram_comment_replies_comment_unique" ON "instagram_comment_replies" ("comment_id");
CREATE INDEX IF NOT EXISTS "instagram_comment_replies_brand_comment_at_idx" ON "instagram_comment_replies" ("brand_id", "comment_at" DESC);
CREATE INDEX IF NOT EXISTS "instagram_comment_replies_status_send_after_idx" ON "instagram_comment_replies" ("status", "send_after");

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "instagram_comment_replies" ENABLE ROW LEVEL SECURITY;
