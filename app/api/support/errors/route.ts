import { NextResponse, type NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { AccessError, guard, requireUser } from "@/lib/auth/workspace";
import { db, schema } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const { editorErrors, workspaces, brands } = schema;

export interface SupportProblem {
  id: string;
  createdAt: string;
  resolvedAt: string | null;
  workspace: string;
  brand: string | null;
  /** The reporter's email when it can be looked up, else a short id. */
  who: string;
  stage: string;
  summary: string;
  detail: string | null;
  context: Record<string, unknown> | null;
}

async function requireSupportUser() {
  const me = await requireUser();
  if (me.role !== "support") throw new AccessError(403, "Nekter Support only.");
  return me;
}

/** Emails for the reporters, from Supabase auth. Anyone it cannot find shows as a short id. */
async function emailsFor(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  try {
    const { createAdminClient } = await import("@/lib/supabase/server");
    const admin = createAdminClient();
    await Promise.all(
      ids.map(async (id) => {
        const { data } = await admin.auth.admin.getUserById(id);
        if (data?.user?.email) out.set(id, data.user.email);
      }),
    );
  } catch {
    // Emails are a nicety.
  }
  return out;
}

async function newest(): Promise<SupportProblem[]> {
  const rows = await db
    .select({
      id: editorErrors.id,
      createdAt: editorErrors.createdAt,
      resolvedAt: editorErrors.resolvedAt,
      workspace: workspaces.name,
      brand: brands.name,
      userId: editorErrors.userId,
      stage: editorErrors.stage,
      summary: editorErrors.summary,
      detail: editorErrors.detail,
      context: editorErrors.context,
    })
    .from(editorErrors)
    .innerJoin(workspaces, eq(workspaces.id, editorErrors.workspaceId))
    .leftJoin(brands, eq(brands.id, editorErrors.brandId))
    .orderBy(desc(editorErrors.createdAt))
    .limit(200);
  const emails = await emailsFor([...new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])))]);
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
    workspace: r.workspace,
    brand: r.brand,
    who: r.userId ? (emails.get(r.userId) ?? `user ${r.userId.slice(0, 8)}`) : "unknown",
    stage: r.stage,
    summary: r.summary,
    detail: r.detail,
    context: r.context,
  }));
}

/** The last 200 problems teammates' Claude Code reported, newest first. Nekter Support only. */
export const GET = guard(async (): Promise<NextResponse> => {
  await requireSupportUser();
  return NextResponse.json({ problems: await newest() });
});

const patchSchema = z.object({ id: z.string().uuid(), resolved: z.boolean().default(true) });

/** Marks one problem resolved (or open again). */
export const PATCH = guard(async (req: NextRequest): Promise<NextResponse> => {
  await requireSupportUser();
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { id, resolved } = parsed.data;
  const updated = await db
    .update(editorErrors)
    .set({ resolvedAt: resolved ? new Date() : null })
    .where(eq(editorErrors.id, id))
    .returning({ id: editorErrors.id });
  if (updated.length === 0) return NextResponse.json({ error: "Not found." }, { status: 404 });
  return NextResponse.json({ problems: await newest() });
});
