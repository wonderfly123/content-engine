import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { deletePhotoFile, finishPhotoUpload, photoActionSchema, startPhotoUpload } from "@/lib/assets/people-photo";
import { photoRefusal } from "@/lib/assets/people-rules";
import { addExtraPhoto, listExtraPhotos, MAX_PERSON_PHOTOS, photoRoom, removeExtraPhoto, viewPersonPhoto } from "@/lib/assets/people-photos";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { brandPeople } from "@/lib/db/schema";
import { withStorage } from "@/lib/media/http";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const FULL = { error: "too_many_photos", message: `A person can have up to ${MAX_PERSON_PHOTOS} photos. Remove one first.` };
const removeQuery = z.object({ photoId: z.string().uuid() }).strict();

/** GET /api/assets/people/[id]/photos: { photos } the person's extra reference photos (the main one is the person's photoUrl), oldest first. */
export const GET = guard(async (_req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const { brandId } = await requireOwned(brandPeople, id);
  return NextResponse.json({ photos: (await listExtraPhotos(id, brandId)).map(viewPersonPhoto), max: MAX_PERSON_PHOTOS });
});

/**
 * POST /api/assets/people/[id]/photos
 *
 *   { action: "start", filename, contentType, size } -> { uploadId, url }   PUT the file to url
 *   { action: "finish", uploadId, filename }         -> { photo, photos }   the small copy is now one more reference photo
 *
 * Same rules as the main photo (images up to 10 MB: 415 / 413). 409 once the person has MAX_PERSON_PHOTOS in all.
 * 503 while storage is not set up.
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
      const room = await photoRoom(id, brandId);
      if (room === null) return NextResponse.json({ error: "not_found" }, { status: 404 });
      if (room === 0) return NextResponse.json(FULL, { status: 409 });
      return NextResponse.json(startPhotoUpload({ workspaceId, personId: id }));
    }
    const done = await finishPhotoUpload({ workspaceId, personId: id, uploadId: body.uploadId, filename: body.filename });
    if (!done.ok) return NextResponse.json({ error: "invalid_photo", message: done.message }, { status: done.status });
    const added = await addExtraPhoto(id, brandId, done.photo);
    if (!added.ok) {
      await deletePhotoFile(done.photo);
      return added.reason === "full" ? NextResponse.json(FULL, { status: 409 }) : NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const photos = (await listExtraPhotos(id, brandId)).map(viewPersonPhoto);
    return NextResponse.json({ photo: viewPersonPhoto(added.photo), photos });
  });
});

/** DELETE /api/assets/people/[id]/photos?photoId= : removes one extra photo and deletes its file. { photos }. */
export const DELETE = guard(async (req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const parsedQuery = removeQuery.safeParse(Object.fromEntries(req.nextUrl.searchParams.entries()));
  if (!parsedQuery.success) return NextResponse.json({ error: "invalid_query", details: parsedQuery.error.flatten() }, { status: 400 });
  const { brandId } = await requireOwned(brandPeople, id);
  const removed = await removeExtraPhoto(id, brandId, parsedQuery.data.photoId);
  if (!removed) return NextResponse.json({ error: "not_found" }, { status: 404 });
  await deletePhotoFile(removed.photo);
  return NextResponse.json({ photos: (await listExtraPhotos(id, brandId)).map(viewPersonPhoto) });
});
