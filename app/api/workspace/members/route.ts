/**
 * /api/workspace/members: the people in the caller's organization (Settings > Team). Organization admin only
 * (requireOrganizationAdmin: 403 for everyone else), and only ever the caller's own organization.
 *   GET  -> { members: [{ userId, email, role, brandIds, createdAt, you }], invites: [{ id, email, role, brandIds, createdAt, lastSentAt }], brands: [{ id, name }] }
 *   POST { email, role?: "organization_admin" | "brand_admin" | "editor" | "viewer" (default editor), brandIds: uuid[] | null }
 *        An organization admin always has every brand: whatever brandIds was sent, null is stored.
 *        Someone who has signed in before is added at once: 201 { result: "added", member }.
 *        Anyone else is invited: an invite is saved and an email sent, 201
 *        { result: "invited", invite, resent, emailSent, emailProblem?, signInLink }. When the email could not
 *        be sent (or one went out under a minute ago) the invite is still saved; `signInLink` is what to pass on.
 * Brand ids must be this organization's (else 404). Rules live in lib/auth/members.ts and lib/auth/invites.ts.
 * Cancelling and resending an invite: members/invites/[id].
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createInvite, listOpenInvites } from "@/lib/auth/invites";
import { sendWorkspaceInvite, workspaceNameOf } from "@/lib/auth/invite-send";
import { addMember, checkBrandIds, listMembers, MemberError, workspaceBrands } from "@/lib/auth/members";
import { displayNameFor, emailsFor, findUserIdByEmail } from "@/lib/auth/user-lookup";
import { ORGANIZATION_ROLES } from "@/lib/auth/roles";
import { guard, requireOrganizationAdmin } from "@/lib/auth/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const brandIdsSchema = z.union([z.null(), z.array(z.string().uuid()).min(1, "Pick at least one brand, or All brands.").max(500)], { message: "Pick at least one brand, or All brands." });
const addSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter an email address.").max(320),
  role: z.enum(ORGANIZATION_ROLES, { message: "Pick a role." }).default("editor"),
  // Checked below, and only for roles that have a brand list: an organization admin's is always null.
  brandIds: z.unknown(),
});

const refused = (err: MemberError) => NextResponse.json({ error: err.message }, { status: err.status });

export const GET = guard(async (): Promise<NextResponse> => {
  const owner = await requireOrganizationAdmin();
  const [members, brands, invites] = await Promise.all([listMembers(owner.workspaceId), workspaceBrands(owner.workspaceId), listOpenInvites(owner.workspaceId)]);
  const emails = await emailsFor(members.map((m) => m.userId));
  return NextResponse.json({
    members: members.map((m) => ({ ...m, email: emails.get(m.userId) ?? null, you: m.userId === owner.user.userId })),
    invites: invites.map(({ id, email, role, brandIds, createdAt, lastSentAt }) => ({ id, email, role, brandIds, createdAt, lastSentAt })),
    brands,
  });
});

export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const owner = await requireOrganizationAdmin();
  const parsed = addSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the form." }, { status: 400 });
  const { role } = parsed.data;
  const listed = role === "organization_admin" ? ({ success: true, data: null } as const) : brandIdsSchema.safeParse(parsed.data.brandIds);
  if (!listed.success) return NextResponse.json({ error: listed.error.issues[0]?.message ?? "Check the form." }, { status: 400 });
  try {
    // Brands first: a brand that is not this organization's answers 404 before anyone is looked up.
    const brandIds = await checkBrandIds(owner.workspaceId, listed.data);
    let userId: string | null;
    try {
      userId = await findUserIdByEmail(parsed.data.email);
    } catch {
      return NextResponse.json({ error: "Couldn't look them up. Try again in a moment." }, { status: 503 });
    }
    if (userId) {
      const member = await addMember(owner.workspaceId, userId, brandIds, role);
      return NextResponse.json({ result: "added", member: { ...member, email: parsed.data.email, you: false } }, { status: 201 });
    }
    // No account yet: save an invite; they join when they sign in with Google using this address.
    const { invite, resent, sendEmail } = await createInvite({ workspaceId: owner.workspaceId, inviter: { id: owner.user.userId, email: owner.user.email }, email: parsed.data.email, brandIds, role });
    const mail = sendEmail
      ? await sendWorkspaceInvite(invite.email, { inviter: (await displayNameFor(owner.user.userId)) || owner.user.email, workspaceName: await workspaceNameOf(owner.workspaceId), role: invite.role })
      : null;
    return NextResponse.json(
      { result: "invited", invite: { id: invite.id, email: invite.email, role: invite.role, brandIds: invite.brandIds, createdAt: invite.createdAt, lastSentAt: invite.lastSentAt }, resent, ...mail },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof MemberError) return refused(err);
    throw err;
  }
});
