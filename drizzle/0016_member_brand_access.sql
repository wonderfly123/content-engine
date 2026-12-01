-- Per-person brand access (lib/auth/workspace.ts, Settings > People).
-- Hand-written to match `workspace_members.brand_ids` in lib/db/schema.ts. Additive: one nullable column.
-- NULL means the member reaches every brand of the workspace (every existing row keeps that). Owners are always NULL.
-- Safe to run again. Already applied to production.

ALTER TABLE "workspace_members" ADD COLUMN IF NOT EXISTS "brand_ids" uuid[];
