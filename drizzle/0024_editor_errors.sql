-- Problems a teammate's Claude Code reported through the connector's report_problem tool (setup, upload, ffmpeg,
-- a tool error it could not get past), for the platform admin to read on Admin > Problems. Hand-written to match
-- `editorErrors` in lib/db/schema.ts. Additive: one new table and one index. Safe to run again. Not yet applied to production.

CREATE TABLE IF NOT EXISTS "editor_errors" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "brand_id" uuid REFERENCES "brands"("id") ON DELETE SET NULL,
  "user_id" uuid,
  "stage" text NOT NULL,
  "summary" text NOT NULL,
  "detail" text,
  "context" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "resolved_at" timestamp with time zone
);

CREATE INDEX IF NOT EXISTS "editor_errors_workspace_created_idx" ON "editor_errors" ("workspace_id", "created_at" DESC);

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "editor_errors" ENABLE ROW LEVEL SECURITY;
