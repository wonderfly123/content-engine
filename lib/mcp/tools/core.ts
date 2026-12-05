/** The two tools that are always on: who the caller is, and which brands they can reach. */
import { eq, inArray } from "drizzle-orm";
import { visibleBrandIds } from "@/lib/auth/workspace";
import { db, schema } from "@/lib/db";
import { getMcpAccess } from "../access-store";
import { defineTool } from "../registry";

export const whoami = defineTool({
  name: "whoami",
  title: "Who am I",
  description: "The signed-in Nekter user: email, home organization and role (organization admin, brand admin, editor or viewer).",
  mode: "read",
  handler: async (_args, ctx) => {
    const [workspace] = await db.select({ name: schema.workspaces.name }).from(schema.workspaces).where(eq(schema.workspaces.id, ctx.workspaceId));
    return { email: ctx.user.email, workspace: { id: ctx.workspaceId, name: workspace?.name ?? "" }, role: ctx.role };
  },
});

export const listBrands = defineTool({
  name: "list_brands",
  title: "List brands",
  description:
    "Every brand the user can reach, with its organization and what Claude may do there (off, read or write) for each feature. Use a brand's slug or id as the `brand` argument of other tools.",
  mode: "read",
  handler: async (_args, ctx) => {
    const ids = await visibleBrandIds(ctx.user.userId);
    if (ids.length === 0) return { brands: [] };
    const rows = await db
      .select({ id: schema.brands.id, slug: schema.brands.slug, name: schema.brands.name, workspaceId: schema.brands.workspaceId })
      .from(schema.brands)
      .where(inArray(schema.brands.id, ids));
    const workspaceIds = [...new Set(rows.map((r) => r.workspaceId))];
    const access = new Map(await Promise.all(workspaceIds.map(async (id) => [id, await getMcpAccess(id)] as const)));
    return {
      brands: rows
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((r) => ({ id: r.id, slug: r.slug, name: r.name, workspaceId: r.workspaceId, access: access.get(r.workspaceId) })),
    };
  },
});

export const coreTools = [whoami, listBrands];
