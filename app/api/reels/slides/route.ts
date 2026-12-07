import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { SLIDES_CHANGED } from "@/lib/reels/slide-order";
import { reorderSlides } from "@/lib/reels/slide-order-server";
import { readsLocalReels } from "@/lib/reels/stores/local-files";
import { SLIDE_FILE } from "@/lib/reels/stores/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ ref: z.string().uuid(), order: z.array(z.string().regex(SLIDE_FILE)).min(2).max(20) }).strict();

/**
 * Rearranges a carousel's pictures. `order` is the slide file names exactly as the view gives them, in the new order: a
 * permutation of the cut's current slides, else 400. Allowed in Review and edit and Final review for anyone who can edit
 * (the guard refuses a Viewer's POST); the rules are in lib/reels/slide-order.ts (pure) and slide-order-server.ts.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwned(schema.reelCuts, (body as { ref?: unknown } | null)?.ref);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  try {
    return NextResponse.json({ cut: await reorderSlides(access, parsed.data.ref, parsed.data.order, await readsLocalReels()) });
  } catch (err) {
    const message = (err as Error).message;
    return NextResponse.json({ error: message === SLIDES_CHANGED ? "invalid request" : message }, { status: 400 });
  }
});
