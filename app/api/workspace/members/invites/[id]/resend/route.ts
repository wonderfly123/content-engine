/**
 * /api/workspace/members/invites/[id]/resend: send an open invitation's email again (Settings > Team).
 * Organization admin only (requireOrganizationAdmin: 403 for everyone else); not an open invite of this organization answers 404.
 *   POST -> { invite, emailSent, emailProblem?, signInLink }
 * At most once a minute per invitation (429 with "Try again in a minute").
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { resendInvite } from "@/lib/auth/invites";
import { MemberError } from "@/lib/auth/members";
import { displayNameFor } from "@/lib/auth/user-lookup";
import { AccessError, guard, requireOrganizationAdmin } from "@/lib/auth/workspace";
import { sendWorkspaceInvite, workspaceNameOf } from "@/lib/auth/invite-send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = guard(async (_req: Request, { params }: Ctx): Promise<NextResponse> => {
  const owner = await requireOrganizationAdmin();
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) throw new AccessError(404, "Not found.");
  try {
    const invite = await resendInvite(owner.workspaceId, id.data.toLowerCase());
    const mail = await sendWorkspaceInvite(invite.email, { inviter: (await displayNameFor(owner.user.userId)) || owner.user.email, workspaceName: await workspaceNameOf(owner.workspaceId), role: invite.role });
    return NextResponse.json({ invite: { id: invite.id, email: invite.email, role: invite.role, brandIds: invite.brandIds, createdAt: invite.createdAt, lastSentAt: invite.lastSentAt }, ...mail });
  } catch (err) {
    if (err instanceof MemberError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});
