/**
 * /api/brands/[id]/app-colors: the brand's accent colours in the app (Settings > Persona & Voice, and the first-visit pop-up).
 *   GET                              -> { appColors, hasWebsite, canEdit }   any member of the brand's organization
 *   PATCH { status: "kept", accent } -> keep or pick an accent                brand admin (403 for everyone else)
 *   PATCH { status: "off" }          -> Nekter's regular colours              brand admin
 *   POST                             -> read the colours off the brand's website and switch on the best one; also answers { found }   brand admin
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { atLeast, type OrganizationRole } from "@/lib/auth/roles";
import { guard, requireBrand, requireBrandAdmin } from "@/lib/auth/workspace";
import { isHexColor } from "@/lib/brands/app-colors";
import { brandAppColors, saveColorChoice, saveRequestedColors } from "@/lib/brands/app-colors-store";
import { findSiteColors } from "@/lib/brands/site-colors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Ctx = { params: Promise<{ id: string }> };

async function answer(brandId: string, role: OrganizationRole, extra: { found?: string[] } = {}): Promise<NextResponse> {
  const brand = await brandAppColors(brandId);
  if (!brand) return NextResponse.json({ error: "Not found." }, { status: 404 });
  return NextResponse.json({ appColors: brand.appColors, hasWebsite: brand.hasWebsite, canEdit: atLeast(role, "brand_admin"), ...extra });
}

export const GET = guard(async (_req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const access = await requireBrand((await params).id);
  return answer(access.brandId, access.role);
});

const bodySchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("kept"), accent: z.string().refine(isHexColor) }),
  z.object({ status: z.literal("off") }),
]);

export const PATCH = guard(async (req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const access = await requireBrandAdmin((await params).id);
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pick a colour, like #2f6f4e." }, { status: 400 });
  await saveColorChoice(access.brandId, parsed.data);
  return answer(access.brandId, access.role);
});

export const POST = guard(async (_req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const access = await requireBrandAdmin((await params).id);
  const brand = await brandAppColors(access.brandId);
  if (!brand?.websiteUrl) return NextResponse.json({ error: "Add your website to this brand first." }, { status: 409 });
  const found = await findSiteColors(brand.websiteUrl);
  await saveRequestedColors(access.brandId, found);
  return answer(access.brandId, access.role, { found });
});
