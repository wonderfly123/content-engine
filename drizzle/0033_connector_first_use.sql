-- First use of the Claude connector (dashboard banner). Hand-written to match `connectorFirstUse` in lib/db/schema-usage.ts.
-- Additive: one new table. Safe to run again. Applied to production on 2026-12-06.
--
-- connector_first_use: one row per person, written the first time their Claude does anything through the connector
-- (/api/mcp). The dashboard's "Set up the Claude connector" banner stays away for that person, on every device, once the
-- row exists. user_id is the Supabase auth user id (no foreign key, like connector_usage). The app treats a missing table
-- as "not used yet", so this code can deploy before the file is run.

CREATE TABLE IF NOT EXISTS "connector_first_use" (
  "user_id" uuid PRIMARY KEY NOT NULL,
  "first_used_at" timestamp with time zone DEFAULT now() NOT NULL
);

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "connector_first_use" ENABLE ROW LEVEL SECURITY;
