import { NextResponse, type NextRequest } from "next/server";
import { atLeast } from "@/lib/auth/roles";
import { guard, requireOrganizationAdmin, requireWorkspace } from "@/lib/auth/workspace";
import { getMcpAccess, setMcpAccess } from "@/lib/mcp/access-store";
import { mcpAccessPatchSchema } from "@/lib/mcp/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What Claude may do in the caller's home workspace. Any member can see it. */
export const GET = guard(async (): Promise<NextResponse> => {
  const { workspaceId, role } = await requireWorkspace();
  return NextResponse.json({ access: await getMcpAccess(workspaceId), canEdit: atLeast(role, "organization_admin") });
});

/** Change some of the switches. Organization admin only. */
export const PUT = guard(async (req: NextRequest): Promise<NextResponse> => {
  const { workspaceId } = await requireOrganizationAdmin();
  const parsed = mcpAccessPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  return NextResponse.json({ access: await setMcpAccess(workspaceId, parsed.data), canEdit: true });
});
