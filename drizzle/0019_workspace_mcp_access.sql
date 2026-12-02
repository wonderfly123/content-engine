-- What Claude (the MCP connector) may do in a workspace: one level (off / read / write) per feature.
-- Hand-written to match `workspaces.mcp_access` in lib/db/schema.ts. Additive: one nullable column.
-- Null means the defaults (every feature on read); see lib/mcp/access.ts.

ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS mcp_access jsonb;
