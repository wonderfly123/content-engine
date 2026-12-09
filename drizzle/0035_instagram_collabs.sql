-- Instagram collab suggestions (Final review "Collab with"). Hand-written to match `assetEvents.instagramHandles`,
-- `brandPeople.instagramHandle` and `brandInstagramAccounts` in lib/db. Additive: two new columns and one new table.
-- Safe to run again.
--
-- asset_events.instagram_handles: the event's accounts (client first, then venue, planner, partner brands), clean
--   usernames without "@", lowercase.
-- brand_people.instagram_handle: the person's own account, or null.
-- brand_instagram_accounts: per-brand saved accounts that the "Collab with" search runs over. One row per brand and
--   handle. Profile fields come from an Instagram Business Discovery lookup and stay null for a personal account.
--   source: 'event', 'person', 'past_collab' or 'lookup' (where it was first saved from).

ALTER TABLE "asset_events" ADD COLUMN IF NOT EXISTS "instagram_handles" text[] DEFAULT '{}'::text[] NOT NULL;
ALTER TABLE "brand_people" ADD COLUMN IF NOT EXISTS "instagram_handle" text;

CREATE TABLE IF NOT EXISTS "brand_instagram_accounts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid NOT NULL REFERENCES "brands"("id") ON DELETE CASCADE,
  "handle" text NOT NULL,
  "display_name" text,
  "picture_url" text,
  "followers" integer,
  "looked_up_at" timestamp with time zone,
  "source" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'brand_instagram_accounts_source_check') THEN
    ALTER TABLE "brand_instagram_accounts" ADD CONSTRAINT "brand_instagram_accounts_source_check"
      CHECK ("source" IN ('event', 'person', 'past_collab', 'lookup'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "brand_instagram_accounts_brand_handle_unique" ON "brand_instagram_accounts" ("brand_id", "handle");

-- Same as every other public table: RLS on with no policies, so only the server's connection reads it.
ALTER TABLE "brand_instagram_accounts" ENABLE ROW LEVEL SECURITY;
