/**
 * /api/workspace/members/invites/[id]: one open invitation of the caller's organization (Settings > Team).
 * Organization admin only (requireOrganizationAdmin: 403 for everyone else); an id that is not an open invite of this organization answers 404.
 *   DELETE -> { ok: true }   cancels it: that address no longer joins the workspace when it signs in.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { revokeInvite } from "@/lib/auth/invites";
import { AccessError, guard, requireOrganizationAdmin } from "@/lib/auth/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const DELETE = guard(async (_req: Request, { params }: Ctx): Promise<NextResponse> => {
  const owner = await requireOrganizationAdmin();
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) throw new AccessError(404, "Not found.");
  await revokeInvite(owner.workspaceId, id.data.toLowerCase());
  return NextResponse.json({ ok: true });
});
