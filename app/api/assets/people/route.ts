import { NextResponse, type NextRequest } from "next/server";
import { createPerson, createPersonSchema, listPeople, listPeopleQuerySchema, PersonNameTakenError, viewPerson } from "@/lib/assets/people";
import { guard, requireBrand } from "@/lib/auth/workspace";

export const runtime = "nodejs";

/**
 * GET /api/assets/people?brandId=
 *
 * The people who appear in the brand's footage (Assets > People), A to Z, each with how many live assets they are
 * tagged in: { people: [{ id, name, photoUrl, notes, createdAt, assetCount }] }. Not workspace members.
 */
export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  const parsed = listPeopleQuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams.entries()));
  if (!parsed.success) return NextResponse.json({ error: "invalid_query", details: parsed.error.flatten() }, { status: 400 });
  const { brandId } = await requireBrand(parsed.data.brandId);
  return NextResponse.json({ people: await listPeople(brandId) });
});

/**
 * POST /api/assets/people { brandId, name, notes? }
 *
 * Adds a person to the brand: { person }. 409 when someone of the brand already has that name (any case).
 * The photo is set afterwards through /api/assets/people/[id]/photo.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const parsed = createPersonSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  const { brandId } = await requireBrand(parsed.data.brandId);
  try {
    const row = await createPerson(brandId, parsed.data);
    return NextResponse.json({ person: { ...viewPerson(row), assetCount: 0 } }, { status: 201 });
  } catch (err) {
    if (err instanceof PersonNameTakenError) return NextResponse.json({ error: "name_taken", message: err.message }, { status: 409 });
    throw err;
  }
});
