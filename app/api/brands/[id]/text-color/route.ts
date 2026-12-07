/**
 * /api/brands/[id]/text-color: the brand's default colour for opening text and captions (Settings > Editor style).
 *   GET   -> { color, canEdit }   any member of the brand's workspace; `color` is a palette name, or null for the house yellow
 *   PATCH -> { color }            an organization admin only (403 for everyone else); a palette name, or null to go back to yellow
 * A colour stored on a cut always wins over this one (lib/reels/text-style.ts).
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { atLeast, type OrganizationRole } from "@/lib/auth/roles";
import { AccessError, guard, ORGANIZATION_ADMIN_ONLY, requireBrand } from "@/lib/auth/workspace";
import { brandDefaultTextColor, setBrandTextColor } from "@/lib/reels/brand-text-color";
import { HOUSE_PALETTE } from "@/lib/reels/text-style";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const answer = async (brandId: string, role: OrganizationRole) =>
  NextResponse.json({ color: (await brandDefaultTextColor(brandId)) ?? null, canEdit: atLeast(role, "organization_admin") });

export const GET = guard(async (_req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const access = await requireBrand((await params).id);
  return answer(access.brandId, access.role);
});

const names = HOUSE_PALETTE.colors.map((c) => c.name) as [string, ...string[]];
const bodySchema = z.object({ color: z.enum(names).nullable() });

export const PATCH = guard(async (req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const access = await requireBrand((await params).id);
  if (!atLeast(access.role, "organization_admin")) throw new AccessError(403, ORGANIZATION_ADMIN_ONLY);
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pick one of the colours shown." }, { status: 400 });
  await setBrandTextColor(access.brandId, parsed.data.color);
  return answer(access.brandId, access.role);
});
