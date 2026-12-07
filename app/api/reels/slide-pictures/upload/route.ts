import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { startPictureFileUpload } from "@/lib/reels/slide-pictures-server";
import { readsLocalReels } from "@/lib/reels/stores/local-files";
import { StorageNotConfiguredError, StorageRequestError } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ ref: z.string().uuid(), contentType: z.string().min(1).max(100), sizeBytes: z.number().int() }).strict();

/**
 * Where the browser puts one picture the reviewer adds to a carousel or picture post from their computer (JPEG, PNG,
 * HEIC/HEIF or WebP, at most 50 MB): an hour-long link to PUT it straight to R2, and the upload id to name it by in
 * POST /api/reels/slide-pictures. The key is built on the server from the row and never leaves it. Review and edit only,
 * for anyone who can edit (the guard refuses a Viewer's POST); the rules are in lib/reels/slide-pictures.ts.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwned(schema.reelCuts, (body as { ref?: unknown } | null)?.ref);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  try {
    const { ref, contentType, sizeBytes } = parsed.data;
    return NextResponse.json(await startPictureFileUpload(access, ref, { contentType, sizeBytes }, access.user.userId, await readsLocalReels()));
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return NextResponse.json({ error: "File storage is not set up on this app yet." }, { status: 503 });
    if (err instanceof StorageRequestError) return NextResponse.json({ error: "File storage did not answer. Try again in a moment." }, { status: 502 });
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});
