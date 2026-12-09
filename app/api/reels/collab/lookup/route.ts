import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { lookupAccount } from "@/lib/assets/instagram-accounts";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { cleanUsername, isUsername } from "@/lib/publishing/collaborators";

export const runtime = "nodejs";

const bodySchema = z.object({ ref: z.string().uuid(), handle: z.string().max(60) }).strict();

/**
 * POST /api/reels/collab/lookup { ref, handle }
 *
 * Looks a username up on Instagram through the cut's brand's connected account and saves what it finds for that brand:
 * { found: true, account } or { found: false } (a personal account, a missing one, or no Instagram connection: the
 * username can still be used, just without a preview). Viewers cannot call it. 400 when `handle` is not a username.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const handle = cleanUsername(parsed.data.handle);
  if (!isUsername(handle)) return NextResponse.json({ error: "That is not an Instagram username." }, { status: 400 });
  const access = await requireOwned(schema.reelCuts, parsed.data.ref);
  const { found, account } = await lookupAccount(access.brandId, handle);
  return NextResponse.json(found ? { found: true, account } : { found: false });
});
