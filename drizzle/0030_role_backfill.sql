-- Moves existing rows to the new role names (lib/auth/roles.ts). Run ONLY AFTER drizzle/0029_roles.sql is applied
-- and the code that reads the new roles is deployed: the new enum values must be committed before they are used, and
-- code from before the rename does not know them. Safe to run again.
-- owner -> organization_admin, staff -> editor, and new members default to organization_admin.
-- Applied to production on 2026-12-04.

UPDATE "workspace_members" SET "role" = 'organization_admin' WHERE "role" = 'owner';
UPDATE "workspace_members" SET "role" = 'editor' WHERE "role" = 'staff';
ALTER TABLE "workspace_members" ALTER COLUMN "role" SET DEFAULT 'organization_admin';
