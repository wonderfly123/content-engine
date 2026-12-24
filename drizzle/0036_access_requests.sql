-- Access requests (Support > Requests). Hand-written to match `accessRequests` in lib/db/schema-support.ts.
-- Additive: one new table. Safe to run again.
-- One row per email (trimmed and lowercased) that asked for an account: from the sign-in page's form ('form') or by
-- signing in with a Google account that has no Nekter account ('google').

CREATE TABLE IF NOT EXISTS "access_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "email" text NOT NULL,
  "name" text,
  "instagram" text,
  "reason" text,
  "source" text NOT NULL,
  "status" text DEFAULT 'new' NOT NULL,
  "request_count" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "decided_at" timestamp with time zone,
  "decided_by" uuid,
  "joined_at" timestamp with time zone,
  CONSTRAINT "access_requests_email_unique" UNIQUE("email"),
  CONSTRAINT "access_requests_source_check" CHECK ("source" IN ('form', 'google')),
  CONSTRAINT "access_requests_status_check" CHECK ("status" IN ('new', 'approved', 'declined', 'joined'))
);

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "access_requests" ENABLE ROW LEVEL SECURITY;
