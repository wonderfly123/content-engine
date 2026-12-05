import { NextResponse } from "next/server";
import { z } from "zod";
import { AccessError, guard } from "@/lib/auth/workspace";
import { requireSupport } from "@/lib/auth/session";
import { currentView, endView, startView, ViewNotFoundError } from "@/lib/auth/support-view";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * View as an organization (lib/auth/support-view.ts). Support routes, not organization routes: they call
 * `requireSupport`, so they work while a view is open (the Viewer write rule belongs to `requireWorkspace` and `requireBrand`).
 */
async function support() {
  try {
    return await requireSupport();
  } catch {
    throw new AccessError(403, "Nekter Support only.");
  }
}

const startSchema = z.object({ workspaceId: z.string().uuid() });

/** The caller's active view (organization name, when it started, minutes left), or { view: null }. */
export const GET = guard(async (): Promise<NextResponse> => {
  const me = await support();
  const view = await currentView(me);
  return NextResponse.json({ view: view ? { workspaceId: view.workspaceId, organization: view.organization, startedAt: view.startedAt.toISOString(), minutesLeft: view.minutesLeft } : null });
});

/** Starts a view of one organization (ends any view already open). */
export const POST = guard(async (req: Request): Promise<NextResponse> => {
  const me = await support();
  const parsed = startSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Name the organization to view." }, { status: 400 });
  try {
    const row = await startView(me.userId, parsed.data.workspaceId);
    return NextResponse.json({ view: { id: row.id, workspaceId: row.workspaceId, startedAt: row.startedAt.toISOString() } }, { status: 201 });
  } catch (err) {
    if (err instanceof ViewNotFoundError) throw new AccessError(404, "Not found.");
    throw err;
  }
});

/** Ends the caller's open view. */
export const DELETE = guard(async (): Promise<NextResponse> => {
  const me = await support();
  await endView(me.userId);
  return NextResponse.json({ ok: true });
});
