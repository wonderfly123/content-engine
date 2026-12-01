/**
 * /api/workspace/members: the people in the caller's workspace (Settings > People). Owner only
 * (requireOwner: 403 for staff), and only ever the caller's own workspace.
 *   GET  -> { members: [{ userId, email, role, brandIds, createdAt, you }], brands: [{ id, name }] }
 *   POST { email, role: "staff", brandIds: uuid[] | null } -> { member }
 *        Adds someone who has signed in before. Nobody is created and no email is sent: an email
 *        that has never signed in answers 422 with "Ask them to sign in once, then add them here."
 * Brand ids must be this workspace's (else 404). Rules live in lib/auth/members.ts.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { addMember, checkBrandIds, listMembers, MemberError, NOT_SIGNED_UP, workspaceBrands } from "@/lib/auth/members";
import { emailsFor, findUserIdByEmail } from "@/lib/auth/user-lookup";
import { guard, requireOwner } from "@/lib/auth/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const addSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter an email address.").max(320),
  role: z.literal("staff"),
  brandIds: z.union([z.null(), z.array(z.string().uuid()).min(1, "Pick at least one brand, or All brands.").max(500)]),
});

const refused = (err: MemberError) => NextResponse.json({ error: err.message }, { status: err.status });

export const GET = guard(async (): Promise<NextResponse> => {
  const owner = await requireOwner();
  const [members, brands] = await Promise.all([listMembers(owner.workspaceId), workspaceBrands(owner.workspaceId)]);
  const emails = await emailsFor(members.map((m) => m.userId));
  return NextResponse.json({
    members: members.map((m) => ({ ...m, email: emails.get(m.userId) ?? null, you: m.userId === owner.user.userId })),
    brands,
  });
});

export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const owner = await requireOwner();
  const parsed = addSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the form." }, { status: 400 });
  try {
    // Brands first: a brand that is not this workspace's answers 404 before anyone is looked up.
    const brandIds = await checkBrandIds(owner.workspaceId, parsed.data.brandIds);
    let userId: string | null;
    try {
      userId = await findUserIdByEmail(parsed.data.email);
    } catch {
      return NextResponse.json({ error: "Couldn't look them up. Try again in a moment." }, { status: 503 });
    }
    if (!userId) return NextResponse.json({ error: NOT_SIGNED_UP, code: "not_signed_up" }, { status: 422 });
    const member = await addMember(owner.workspaceId, userId, brandIds);
    return NextResponse.json({ member: { ...member, email: parsed.data.email, you: false } }, { status: 201 });
  } catch (err) {
    if (err instanceof MemberError) return refused(err);
    throw err;
  }
});
