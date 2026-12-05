import { NextResponse, type NextRequest } from "next/server";
import { guard, requireOwner, requireWorkspace } from "@/lib/auth/workspace";
import { getMcpAccess, setMcpAccess } from "@/lib/mcp/access-store";
import { mcpAccessPatchSchema } from "@/lib/mcp/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What Claude may do in the caller's home workspace. Any member can see it. */
export const GET = guard(async (): Promise<NextResponse> => {
  const { workspaceId, role } = await requireWorkspace();
  return NextResponse.json({ access: await getMcpAccess(workspaceId), canEdit: role === "organization_admin" });
});

/** Change some of the switches. Owner only. */
export const PUT = guard(async (req: NextRequest): Promise<NextResponse> => {
  const { workspaceId } = await requireOwner();
  const parsed = mcpAccessPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  return NextResponse.json({ access: await setMcpAccess(workspaceId, parsed.data), canEdit: true });
});
