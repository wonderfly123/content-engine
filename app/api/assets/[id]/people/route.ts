import { NextResponse, type NextRequest } from "next/server";
import { assetPersonSchema, peopleOfAsset, tagAsset, untagAsset } from "@/lib/assets/people";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { assets } from "@/lib/db/schema";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** Everyone tagged on the asset now, and the face matcher's suggestions still waiting. */
async function answer(id: string, brandId: string): Promise<NextResponse> {
  const [people, suggested] = await Promise.all([peopleOfAsset(id, brandId), peopleOfAsset(id, brandId, "suggested")]);
  return NextResponse.json({ people, suggested });
}

/**
 * POST /api/assets/[id]/people { personId }
 *
 * Tags a person in this asset by hand, which also confirms a suggestion: { people, suggested }. The person must be one
 * of the asset's own brand; anyone else answers 404, the same as an asset that is not the caller's.
 */
export const POST = guard(async (req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const parsed = assetPersonSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  const { brandId, user } = await requireOwned(assets, id);
  // Confirming a suggestion adds no face to the person's references here: extra references come from
  // `brand_people_photos` (lib/assets/people-photos.ts), which people add on Assets > People.
  if (!(await tagAsset(id, brandId, parsed.data.personId, user.userId))) return NextResponse.json({ error: "Not found." }, { status: 404 });
  return answer(id, brandId);
});

/**
 * DELETE /api/assets/[id]/people?personId= : takes the person off this asset, or answers "Not them" to a suggestion.
 * The tag is kept as rejected so the face matcher never adds it back. { people, suggested }.
 */
export const DELETE = guard(async (req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const parsed = assetPersonSchema.safeParse(Object.fromEntries(req.nextUrl.searchParams.entries()));
  if (!parsed.success) return NextResponse.json({ error: "invalid_query", details: parsed.error.flatten() }, { status: 400 });
  const { brandId } = await requireOwned(assets, id);
  if (!(await untagAsset(id, brandId, parsed.data.personId))) return NextResponse.json({ error: "Not found." }, { status: 404 });
  return answer(id, brandId);
});
