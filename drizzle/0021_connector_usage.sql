-- What each person's connector has used of a shared outside account (Epidemic Sound searches and downloads),
-- counted over a rolling day by lib/mcp/usage.ts. Hand-written to match `connectorUsage` in lib/db/schema.ts.
-- Additive: one new table and one index. Safe to run again. Not yet applied to production.

CREATE TABLE IF NOT EXISTS "connector_usage" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "connector_usage_lookup_idx" ON "connector_usage" ("workspace_id", "user_id", "kind", "created_at");

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "connector_usage" ENABLE ROW LEVEL SECURITY;
