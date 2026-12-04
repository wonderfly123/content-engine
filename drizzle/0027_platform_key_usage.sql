-- Spend on the platform's own Anthropic key (the credential of the workspace named by PLATFORM_KEY_WORKSPACE_ID), for
-- workspaces with no working key of their own: asset tagging, event-name cleanup, conversation naming and onboarding
-- brand research (lib/credentials/platform.ts). The resolver sums a workspace's month from here to enforce its
-- allowance. Hand-written to match `platformKeyUsage` in lib/db/schema-usage.ts. Additive: one new table and one
-- index. Safe to run again. Not yet applied to production.

CREATE TABLE IF NOT EXISTS "platform_key_usage" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "purpose" text NOT NULL,
  "model" text NOT NULL,
  "input_tokens" integer DEFAULT 0 NOT NULL,
  "output_tokens" integer DEFAULT 0 NOT NULL,
  "cost_usd" numeric(12, 6) DEFAULT '0' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "platform_key_usage_workspace_created_idx" ON "platform_key_usage" ("workspace_id", "created_at");

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "platform_key_usage" ENABLE ROW LEVEL SECURITY;
