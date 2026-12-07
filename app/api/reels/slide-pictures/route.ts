import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { removeSlidePicture, startSlidePicture } from "@/lib/reels/slide-pictures-server";
import { readsLocalReels } from "@/lib/reels/stores/local-files";
import { MAX_SLIDES, SLIDE_FILE } from "@/lib/reels/stores/types";
import { StorageNotConfiguredError, StorageRequestError } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ref = z.string().uuid();
const file = z.string().regex(SLIDE_FILE);
const source = z.union([z.object({ upload: z.string().uuid() }).strict(), z.object({ asset: z.string().uuid() }).strict()]);
const focus = z.object({ x: z.number().finite().min(0).max(1), y: z.number().finite().min(0).max(1) }).strict();
const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), ref, at: z.number().int().min(0).max(MAX_SLIDES).optional(), source, focus }).strict(),
  z.object({ action: z.literal("replace"), ref, file, source, focus }).strict(),
  z.object({ action: z.literal("remove"), ref, file }).strict(),
]);

/**
 * Changes which pictures are in a carousel or single picture post. `add` makes a new slide from a picture (an upload
 * from POST /api/reels/slide-pictures/upload, named by its id, or a library picture of the same brand, named by its
 * asset id) cropped around `focus` (0 to 1), at `at` or the end; `replace` does the same in place of slide `file`, which
 * keeps its text; both answer at once with the cut and the new picture's `id` while the render service makes it.
 * `remove` takes slide `file` out at once. Review and edit only, for anyone who can edit (the guard refuses a Viewer's
 * POST); the rules are in lib/reels/slide-pictures.ts. The browser never names a storage key.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwned(schema.reelCuts, (body as { ref?: unknown } | null)?.ref);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const admin = await readsLocalReels();
  try {
    const d = parsed.data;
    if (d.action === "remove") return NextResponse.json({ cut: await removeSlidePicture(access, d.ref, d.file, admin) });
    const input = d.action === "add" ? { action: d.action, at: d.at, source: d.source, focus: d.focus } : { action: d.action, file: d.file, source: d.source, focus: d.focus };
    return NextResponse.json(await startSlidePicture(access, d.ref, input, { by: access.user.userId, origin: req.nextUrl.origin }, admin));
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return NextResponse.json({ error: "File storage is not set up on this app yet." }, { status: 503 });
    if (err instanceof StorageRequestError) return NextResponse.json({ error: "File storage did not answer. Try again in a moment." }, { status: 502 });
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});
