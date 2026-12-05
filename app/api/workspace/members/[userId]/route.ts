/**
 * /api/workspace/members/[userId]: one person in the caller's workspace (Settings > People).
 * Organization admin only (requireOrganizationAdmin: 403 for everyone else); someone outside the caller's workspace answers 404.
 *   PATCH  { brandIds: uuid[] | null } -> { member }   which brands they reach (null: every brand).
 *          An owner always has every brand (400).
 *   DELETE -> { ok: true }                             takes them out; never the last owner (409).
 * Rules live in lib/auth/members.ts.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { MemberError, removeMember, setMemberBrands } from "@/lib/auth/members";
import { AccessError, guard, requireOrganizationAdmin } from "@/lib/auth/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ userId: string }> };

const userIdSchema = z.string().uuid();
const patchSchema = z.object({
  brandIds: z.union([z.null(), z.array(z.string().uuid()).min(1, "Pick at least one brand, or All brands.").max(500)]),
});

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
    const member = await setMemberBrands(owner.workspaceId, userId, parsed.data.brandIds);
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
