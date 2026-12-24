-- Instagram direct messages received on the Meta webhook (read by the connector's list_direct_messages). Hand-written
-- to match `instagramConversations` and `instagramMessages` in lib/db/schema-instagram-messages.ts. Additive: two new
-- tables. Safe to run again.
--
-- instagram_conversations: one row per brand and other person (their Instagram-scoped id).
-- instagram_messages: one row per message. `mid` is Meta's message id, unique within its conversation, so a redelivered
--   webhook stores a message once. Only attachment types are kept, never their URLs.

CREATE TABLE IF NOT EXISTS "instagram_conversations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "ig_account_id" text NOT NULL,
  "participant_id" text NOT NULL,
  "participant_username" text,
  "last_message_at" timestamp with time zone NOT NULL,
  "last_message_from_us" boolean NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "instagram_conversations_brand_participant_unique" ON "instagram_conversations" ("brand_id", "participant_id");
CREATE INDEX IF NOT EXISTS "instagram_conversations_brand_last_message_idx" ON "instagram_conversations" ("brand_id", "last_message_at");

CREATE TABLE IF NOT EXISTS "instagram_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conversation_id" uuid NOT NULL REFERENCES "instagram_conversations"("id") ON DELETE CASCADE,
  "mid" text NOT NULL,
  "from_us" boolean NOT NULL,
  "text" text DEFAULT '' NOT NULL,
  "attachment_types" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "deleted_at" timestamp with time zone,
  "sent_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "instagram_messages_conversation_mid_unique" ON "instagram_messages" ("conversation_id", "mid");
CREATE INDEX IF NOT EXISTS "instagram_messages_mid_idx" ON "instagram_messages" ("mid");
CREATE INDEX IF NOT EXISTS "instagram_messages_conversation_sent_idx" ON "instagram_messages" ("conversation_id", "sent_at");

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "instagram_conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "instagram_messages" ENABLE ROW LEVEL SECURITY;
