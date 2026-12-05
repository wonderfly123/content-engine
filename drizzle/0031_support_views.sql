-- "View as an organization" (Nekter Support > Views). Hand-written to match `supportViews` in lib/db/schema-support.ts.
-- Additive: one new table and one index. Safe to run again. Applied to production 2026-12-05.
-- One row per time a Nekter Support person opened an organization to look at it (read-only, for up to one hour).
-- ended_at stays null while the view is open; the app also treats a view older than 60 minutes as over.

CREATE TABLE IF NOT EXISTS "support_views" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "support_user_id" uuid NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "ended_at" timestamp with time zone
);

CREATE INDEX IF NOT EXISTS "support_views_user_started_idx" ON "support_views" ("support_user_id", "started_at" DESC);

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "support_views" ENABLE ROW LEVEL SECURITY;
