/** Reads and writes a workspace's MCP switches (workspaces.mcp_access). */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { parseMcpAccess, type McpAccess, type McpAccessPatch } from "./access";

/** The workspace's switches, defaults filled in. */
export async function getMcpAccess(workspaceId: string): Promise<McpAccess> {
  const [row] = await db.select({ mcpAccess: schema.workspaces.mcpAccess }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId)).limit(1);
  return parseMcpAccess(row?.mcpAccess);
}

/** Changes only the features named in `partial`; the rest keep their level. Returns the result. */
export async function setMcpAccess(workspaceId: string, partial: McpAccessPatch): Promise<McpAccess> {
  const next = { ...(await getMcpAccess(workspaceId)) };
  for (const [feature, level] of Object.entries(partial)) {
    if (level) next[feature as keyof McpAccess] = level;
  }
  await db.update(schema.workspaces).set({ mcpAccess: next, updatedAt: new Date() }).where(eq(schema.workspaces.id, workspaceId));
  return next;
}
