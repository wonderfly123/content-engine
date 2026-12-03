-- Cuts a teammate's own Claude Code uploads through the connector for the Reels review pipeline
-- (Review and edit, Final review, then the Calendar). One row per (brand, job, cut id); a new upload
-- of the same cut is the next version in the same row. Hand-written to match `reelCuts` in
-- lib/db/schema-reels.ts. Additive: one new table and its indexes. Safe to run again. Not yet applied to production.

CREATE TABLE IF NOT EXISTS "reel_cuts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "job" text NOT NULL,
  "cut_id" text NOT NULL,
  "cut" jsonb NOT NULL,
  "version" integer DEFAULT 0 NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "pending" jsonb,
  "history" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "uploaded_by" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "reel_cuts_brand_job_cut_unique" ON "reel_cuts" ("brand_id", "job", "cut_id");
CREATE INDEX IF NOT EXISTS "reel_cuts_brand_status_idx" ON "reel_cuts" ("brand_id", "status", "updated_at");
CREATE INDEX IF NOT EXISTS "reel_cuts_workspace_idx" ON "reel_cuts" ("workspace_id");

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "reel_cuts" ENABLE ROW LEVEL SECURITY;
