import { NextResponse, type NextRequest } from "next/server";
import { AccessError, guard } from "@/lib/auth/workspace";
import { requireSupport } from "@/lib/auth/session";
import { listViews } from "@/lib/auth/support-view";
import { emailsFor } from "@/lib/auth/user-lookup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface SupportViewLogEntry {
  id: string;
  who: string;
  organization: string;
  workspaceId: string;
  startedAt: string;
  endedAt: string | null;
}

/** The log of every time Nekter Support opened an organization, newest first. Nekter Support only. */
export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  try {
    await requireSupport();
  } catch {
    throw new AccessError(403, "Nekter Support only.");
  }
  const asked = Number(req.nextUrl.searchParams.get("limit"));
  const rows = await listViews(Number.isFinite(asked) && asked > 0 ? asked : 200);
  const emails = await emailsFor(rows.map((r) => r.supportUserId));
  const views: SupportViewLogEntry[] = rows.map((r) => ({
    id: r.id,
    who: emails.get(r.supportUserId) ?? r.supportUserId.slice(0, 8),
    organization: r.organization,
    workspaceId: r.workspaceId,
    startedAt: r.startedAt.toISOString(),
    endedAt: r.endedAt ? r.endedAt.toISOString() : null,
  }));
  return NextResponse.json({ views });
});
