import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { SLIDES_CHANGED } from "@/lib/reels/slide-order";
import { saveSlideFrame } from "@/lib/reels/slide-frame-server";
import { readsLocalReels } from "@/lib/reels/stores/local-files";
import { SLIDE_FILE } from "@/lib/reels/stores/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const num = z.number().finite();
const frameSchema = z.object({ zoom: num, x: num, y: num }).strict();
const bodySchema = z.object({ ref: z.string().uuid(), file: z.string().regex(SLIDE_FILE), frame: frameSchema.nullable() }).strict();

/**
 * Sets or clears the zoom and place of one slide of a carousel or single picture post (`frame` null, or zoom 1: not
 * zoomed). `file` is the slide's name as the view gives it. Allowed in Review and edit for anyone who can edit (the guard
 * refuses a Viewer's POST); the rules are in lib/reels/slide-frame-server.ts. Accept puts the frame on the pictures.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwned(schema.reelCuts, (body as { ref?: unknown } | null)?.ref);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  try {
    return NextResponse.json({ cut: await saveSlideFrame(access, parsed.data.ref, parsed.data.file, parsed.data.frame, await readsLocalReels()) });
  } catch (err) {
    const message = (err as Error).message;
    return NextResponse.json({ error: message === SLIDES_CHANGED ? "invalid request" : message }, { status: 400 });
  }
});
