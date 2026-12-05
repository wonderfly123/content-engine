-- Four organization roles (lib/auth/roles.ts): organization_admin, brand_admin, editor, viewer.
-- Hand-written to match `workspaceRoleValues` and `workspaceInvites.role` in lib/db. Additive and safe to run again:
-- the old values "owner" and "staff" stay in the enum, and the code running today keeps working with them.
-- `ALTER TYPE ... ADD VALUE` cannot run inside a transaction together with statements that use the new value, so run
-- each statement on its own (not wrapped in one BEGIN ... COMMIT): the column below uses the new value 'editor' as its
-- default, which is only allowed once the ADD VALUE above it has committed. Moving old rows and the
-- `workspace_members.role` default to the new values is the separate file 0030_role_backfill.sql, run only after the
-- new code is live.
-- Applied to production 2026-12-05.

ALTER TYPE "workspace_role" ADD VALUE IF NOT EXISTS 'organization_admin';
ALTER TYPE "workspace_role" ADD VALUE IF NOT EXISTS 'brand_admin';
ALTER TYPE "workspace_role" ADD VALUE IF NOT EXISTS 'editor';
ALTER TYPE "workspace_role" ADD VALUE IF NOT EXISTS 'viewer';

-- The role an invited person joins with. Open invites that exist today get 'editor', which is what "staff" meant.
ALTER TABLE "workspace_invites" ADD COLUMN IF NOT EXISTS "role" "workspace_role" NOT NULL DEFAULT 'editor';
