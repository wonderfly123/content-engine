-- Invite someone by email who has not signed in yet (lib/auth/invites.ts, Settings > People).
-- Hand-written to match `workspaceInvites` in lib/db/schema.ts. Additive: one new table and its indexes. Safe to run again.
-- `email` is stored trimmed and lowercased; `brand_ids` null means every brand. An invite is open while accepted_at and
-- revoked_at are both null, and a workspace has at most one open invite per email (the partial unique index).
-- Not yet applied to production.

CREATE TABLE IF NOT EXISTS "workspace_invites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "email" text NOT NULL,
  "brand_ids" uuid[],
  "invited_by" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_sent_at" timestamp with time zone DEFAULT now() NOT NULL,
  "accepted_at" timestamp with time zone,
  "accepted_by" uuid,
  "revoked_at" timestamp with time zone
);

CREATE UNIQUE INDEX IF NOT EXISTS "workspace_invites_open_unique" ON "workspace_invites" ("workspace_id", "email") WHERE "accepted_at" IS NULL AND "revoked_at" IS NULL;
CREATE INDEX IF NOT EXISTS "workspace_invites_email_idx" ON "workspace_invites" ("email");

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "workspace_invites" ENABLE ROW LEVEL SECURITY;
