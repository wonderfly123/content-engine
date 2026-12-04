import { NextResponse, type NextRequest } from "next/server";
import { setPersonPhoto, viewPerson } from "@/lib/assets/people";
import { deletePhotoFile, finishPhotoUpload, photoActionSchema, startPhotoUpload } from "@/lib/assets/people-photo";
import { photoRefusal } from "@/lib/assets/people-rules";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { brandPeople } from "@/lib/db/schema";
import { withStorage } from "@/lib/media/http";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/assets/people/[id]/photo
 *
 *   { action: "start", filename, contentType, size } -> { uploadId, url }   PUT the file to url
 *   { action: "finish", uploadId, filename }         -> { person }          the small copy is now the person's photo
 *
 * Images only, up to 10 MB (415 / 413). The replaced photo's file is deleted. 503 while storage is not set up.
 */
export const POST = guard(async (req: NextRequest, ctx: RouteContext): Promise<Response> => {
  const { id } = await ctx.params;
  const parsed = photoActionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  const { brandId, workspaceId } = await requireOwned(brandPeople, id);
  const body = parsed.data;
  return withStorage(async () => {
    if (body.action === "start") {
      const refusal = photoRefusal({ name: body.filename, type: body.contentType, size: body.size });
      if (refusal) return NextResponse.json({ error: "invalid_photo", message: refusal.message }, { status: refusal.status });
      return NextResponse.json(startPhotoUpload({ workspaceId, personId: id }));
    }
    const done = await finishPhotoUpload({ workspaceId, personId: id, uploadId: body.uploadId, filename: body.filename });
    if (!done.ok) return NextResponse.json({ error: "invalid_photo", message: done.message }, { status: done.status });
    const saved = await setPersonPhoto(id, brandId, done.photo);
    if (!saved) {
      await deletePhotoFile(done.photo);
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    await deletePhotoFile(saved.previous);
    return NextResponse.json({ person: viewPerson(saved.person) });
  });
});

/** DELETE /api/assets/people/[id]/photo: back to initials; the file is deleted. { person }. */
export const DELETE = guard(async (_req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const { brandId } = await requireOwned(brandPeople, id);
  const saved = await setPersonPhoto(id, brandId, null);
  if (!saved) return NextResponse.json({ error: "not_found" }, { status: 404 });
  await deletePhotoFile(saved.previous);
  return NextResponse.json({ person: viewPerson(saved.person) });
});
