import { NextResponse, type NextRequest } from "next/server";
import { asc, eq, isNull, sql } from "drizzle-orm";
import { STORAGE_LIMIT_BYTES } from "@/lib/limits/storage";
import { z } from "zod";
import { AccessError, guard, listMemberships, requireUser } from "@/lib/auth/workspace";
import { db, schema } from "@/lib/db";
import { workspaceStatusValues } from "@/lib/db/enums";
import { mcpAccessPatchSchema, parseMcpAccess, type McpAccess } from "@/lib/mcp/access";
import { setMcpAccess } from "@/lib/mcp/access-store";
import { normalizeRole, type OrganizationRole } from "@/lib/auth/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface SupportWorkspace {
  id: string;
  name: string;
  status: "active" | "disabled";
  createdAt: string;
  members: Array<{ email: string; role: OrganizationRole }>;
  brands: number;
  /** The brands that can be handed out (not archived), for the brand picker when approving someone into this workspace. */
  brandList: Array<{ id: string; name: string }>;
  storageBytes: number;
  /** The allowance in force (its own, or the default). */
  storageLimitBytes: number;
  /** True when the workspace has its own allowance rather than the default. */
  customLimit: boolean;
  /** What Claude (the connector) may do in this workspace, defaults filled in. */
  mcpAccess: McpAccess;
  /** True when the Nekter Support person looking at the list belongs to this organization. */
  isYours: boolean;
}

async function emailsById(): Promise<Map<string, string>> {
  const { createAdminClient } = await import("@/lib/supabase/server");
  const admin = createAdminClient();
  const out = new Map<string, string>();
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    for (const u of data.users) out.set(u.id, u.email ?? "");
    if (data.users.length < 200) break;
  }
  return out;
}

/** Runs one step of the list and logs how long it took, so a step that never answers shows in the function's logs. */
async function step<T>(name: string, run: () => PromiseLike<T>): Promise<T> {
  const started = Date.now();
  console.info(`[support/organizations] ${name}: start`);
  try {
    return await run();
  } finally {
    console.info(`[support/organizations] ${name}: ${Date.now() - started} ms`);
  }
}

async function listAll(youId: string): Promise<SupportWorkspace[]> {
  // One after another, not all at once: together they asked for more database connections than the pool holds
  // (lib/db/index.ts, max 5), and on the live site the request then never answered. Each is a small query.
  const workspaces = await step("workspaces", () => db.select().from(schema.workspaces));
  const members = await step("members", () => db.select().from(schema.workspaceMembers));
  const brandCounts = await step("brand counts", () =>
    db.select({ workspaceId: schema.brands.workspaceId, n: sql<number>`count(*)::int` }).from(schema.brands).groupBy(schema.brands.workspaceId),
  );
  const brandNames = await step("brand names", () =>
    db
      .select({ id: schema.brands.id, name: schema.brands.name, workspaceId: schema.brands.workspaceId })
      .from(schema.brands)
      .where(sql`${schema.brands.status} <> 'archived'`)
      .orderBy(asc(schema.brands.name)),
  );
  const storage = await step("asset storage", () =>
    db
      .select({ workspaceId: schema.brands.workspaceId, bytes: sql<string>`coalesce(sum(${schema.assets.sizeBytes}), 0)` })
      .from(schema.assets)
      .innerJoin(schema.brands, eq(schema.brands.id, schema.assets.brandId))
      .groupBy(schema.brands.workspaceId),
  );
  const media = await step("media storage", () =>
    db
      .select({ workspaceId: schema.mediaObjects.workspaceId, bytes: sql<string>`coalesce(sum(${schema.mediaObjects.sizeBytes}), 0)` })
      .from(schema.mediaObjects)
      .where(isNull(schema.mediaObjects.deletedAt))
      .groupBy(schema.mediaObjects.workspaceId),
  );
  const emails = await step("member emails", () => emailsById());
  return workspaces
    .map((w) => {
      const mine = members.filter((m) => m.workspaceId === w.id);
      return {
        id: w.id,
        name: w.name,
        status: w.status,
        createdAt: w.createdAt.toISOString(),
        members: mine.map((m) => ({ email: emails.get(m.userId) ?? "(unknown)", role: normalizeRole(m.role) })),
        brands: brandCounts.find((b) => b.workspaceId === w.id)?.n ?? 0,
        brandList: brandNames.filter((b) => b.workspaceId === w.id).map((b) => ({ id: b.id, name: b.name })),
        storageBytes: Number(storage.find((s) => s.workspaceId === w.id)?.bytes ?? 0) + Number(media.find((m) => m.workspaceId === w.id)?.bytes ?? 0),
        storageLimitBytes: w.storageLimitBytes && w.storageLimitBytes > 0 ? w.storageLimitBytes : STORAGE_LIMIT_BYTES,
        customLimit: Boolean(w.storageLimitBytes && w.storageLimitBytes > 0),
        mcpAccess: parseMcpAccess(w.mcpAccess),
        isYours: mine.some((m) => m.userId === youId),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Every organization on the platform. Nekter Support only. */
export const GET = guard(async (): Promise<NextResponse> => {
  const me = await step("signed-in user", () => requireUser());
  if (me.role !== "support") throw new AccessError(403, "Nekter Support only.");
  // `homeWorkspaceId` is the Support person's own home organization (oldest membership), where the approve dialog starts.
  const [home] = await step("memberships", () => listMemberships(me.userId));
  const workspaces = await listAll(me.userId);
  console.info(`[support/organizations] answering with ${workspaces.length} workspaces`);
  return NextResponse.json({ workspaces, homeWorkspaceId: home?.workspaceId ?? null });
});

// Either disable / re-enable a workspace, set its storage allowance in GB (null goes back to the default),
// or change what Claude may do there (any subset of the switches).
const patchSchema = z.union([
  z.object({ id: z.string().uuid(), mcpAccess: mcpAccessPatchSchema }),
  z.object({ id: z.string().uuid(), status: z.enum(workspaceStatusValues) }),
  z.object({ id: z.string().uuid(), storageLimitGb: z.number().int().min(1).max(10000).nullable() }),
]);

/** Disable or re-enable a workspace. A disabled workspace's members can reach none of its brands. */
export const PATCH = guard(async (req: NextRequest): Promise<NextResponse> => {
  const me = await requireUser();
  if (me.role !== "support") throw new AccessError(403, "Nekter Support only.");
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  if ("mcpAccess" in parsed.data) {
    await setMcpAccess(parsed.data.id, parsed.data.mcpAccess);
    return NextResponse.json({ workspaces: await listAll(me.userId) });
  }
  if ("storageLimitGb" in parsed.data) {
    const { id, storageLimitGb } = parsed.data;
    await db
      .update(schema.workspaces)
      .set({ storageLimitBytes: storageLimitGb === null ? null : storageLimitGb * 1024 ** 3, updatedAt: new Date() })
      .where(eq(schema.workspaces.id, id));
    return NextResponse.json({ workspaces: await listAll(me.userId) });
  }
  const { id, status } = parsed.data;
  if (status === "disabled") {
    const [own] = await db.select({ userId: schema.workspaceMembers.userId }).from(schema.workspaceMembers).where(sql`${schema.workspaceMembers.workspaceId} = ${id} and ${schema.workspaceMembers.userId} = ${me.userId}`).limit(1);
    if (own) return NextResponse.json({ error: "You can't disable a workspace you belong to." }, { status: 400 });
  }
  await db.update(schema.workspaces).set({ status, updatedAt: new Date() }).where(eq(schema.workspaces.id, id));
  return NextResponse.json({ workspaces: await listAll(me.userId) });
});
