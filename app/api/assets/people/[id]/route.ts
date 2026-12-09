import { NextResponse, type NextRequest } from "next/server";
import { deletePerson, PersonNameTakenError, updatePerson, updatePersonSchema, viewPerson } from "@/lib/assets/people";
import { saveHandles } from "@/lib/assets/instagram-accounts";
import { deletePhotoFile } from "@/lib/assets/people-photo";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { brandPeople } from "@/lib/db/schema";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * PATCH /api/assets/people/[id] { name?, notes?, instagramHandle? }
 *
 * Renames a person or changes their notes (null clears them): { person }. 409 when another person of the brand has
 * that name. 404 when the person is not the caller's.
 */
export const PATCH = guard(async (req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const parsed = updatePersonSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  if (Object.keys(parsed.data).length === 0) return NextResponse.json({ error: "no_fields" }, { status: 400 });
  const { brandId } = await requireOwned(brandPeople, id);
  try {
    const row = await updatePerson(id, brandId, parsed.data);
    if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (parsed.data.instagramHandle) await saveHandles(brandId, [parsed.data.instagramHandle], "person");
    return NextResponse.json({ person: viewPerson(row) });
  } catch (err) {
    if (err instanceof PersonNameTakenError) return NextResponse.json({ error: "name_taken", message: err.message }, { status: 409 });
    throw err;
  }
});

/**
 * DELETE /api/assets/people/[id]
 *
 * Removes the person and every tag of theirs; the assets stay as they are. { deleted: true, tagsRemoved }.
 */
export const DELETE = guard(async (_req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const { brandId } = await requireOwned(brandPeople, id);
  const result = await deletePerson(id, brandId);
  if (!result) return NextResponse.json({ error: "not_found" }, { status: 404 });
  await Promise.all([result.photo, ...result.extraPhotos].map((p) => deletePhotoFile(p)));
  return NextResponse.json({ deleted: true, tagsRemoved: result.tagsRemoved });
});
