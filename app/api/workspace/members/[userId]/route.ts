/**
 * /api/workspace/members/[userId]: one person in the caller's organization (Settings > Team).
 * Organization admin only (requireOrganizationAdmin: 403 for everyone else); someone outside the caller's organization answers 404.
 *   PATCH  { role?, brandIds? } -> { member }   a new role and/or which brands they reach (null: every brand). At least one.
 *          Making someone an organization admin clears their brand list; an organization admin always has every brand (400).
 *          The only organization admin cannot be demoted (409).
 *   DELETE -> { ok: true }                      takes them out; never the only organization admin (409).
 * An organization admin may change or remove another one, and change their own role while another remains.
 * Rules live in lib/auth/members.ts.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { MemberError, removeMember, updateMember } from "@/lib/auth/members";
import { ORGANIZATION_ROLES } from "@/lib/auth/roles";
import { AccessError, guard, requireOrganizationAdmin } from "@/lib/auth/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ userId: string }> };

const userIdSchema = z.string().uuid();
const patchSchema = z
  .object({
    role: z.enum(ORGANIZATION_ROLES, { message: "Pick a role." }).optional(),
    brandIds: z.union([z.null(), z.array(z.string().uuid()).min(1, "Pick at least one brand, or All brands.").max(500)]).optional(),
  })
  .refine((v) => v.role !== undefined || v.brandIds !== undefined, { message: "Change a role or the brands." });

async function target(params: Ctx["params"]): Promise<string> {
  const parsed = userIdSchema.safeParse((await params).userId);
  if (!parsed.success) throw new AccessError(404, "Not found.");
  return parsed.data.toLowerCase();
}

const refused = (err: MemberError) => NextResponse.json({ error: err.message }, { status: err.status });

export const PATCH = guard(async (req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const owner = await requireOrganizationAdmin();
  const userId = await target(params);
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the form." }, { status: 400 });
  try {
    const member = await updateMember(owner.workspaceId, userId, parsed.data);
    return NextResponse.json({ member });
  } catch (err) {
    if (err instanceof MemberError) return refused(err);
    throw err;
  }
});

export const DELETE = guard(async (_req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const owner = await requireOrganizationAdmin();
  const userId = await target(params);
  try {
    await removeMember(owner.workspaceId, userId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof MemberError) return refused(err);
    throw err;
  }
});
