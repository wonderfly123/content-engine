import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireBrand } from "@/lib/auth/workspace";
import { addInspirationAccount, listInspiration } from "@/lib/inspiration/accounts";
import { parseHandleInput } from "@/lib/inspiration/handle";

export const runtime = "nodejs";
export const maxDuration = 60;

const querySchema = z.object({ brandId: z.string().min(1) });
const bodySchema = z.object({ brandId: z.string().min(1), handle: z.string().min(1).max(300) });

/**
 * GET /api/inspiration?brandId=
 *
 * The brand's inspiration accounts (approved and suggested) and the reels of the approved ones: { accounts, reels }.
 */
export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams.entries()));
  if (!parsed.success) return NextResponse.json({ error: "invalid_query", details: parsed.error.flatten() }, { status: 400 });
  const { brandId } = await requireBrand(parsed.data.brandId);
  return NextResponse.json(await listInspiration(brandId));
});

/**
 * POST /api/inspiration { brandId, handle }
 *
 * Adds a creator by username or profile link and reads their reels: { account, reels }. 422 when Instagram can't
 * read the account, 409 when the brand already has it.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  const { brandId } = await requireBrand(parsed.data.brandId);
  const handle = parseHandleInput(parsed.data.handle);
  if (!handle) return NextResponse.json({ error: "invalid_handle", message: "Enter an Instagram username or a link to a profile." }, { status: 400 });
  const result = await addInspirationAccount({ brandId, handle, status: "approved", storeReels: true });
  if (result.outcome === "failed") return NextResponse.json({ error: result.reason, message: result.message }, { status: 422 });
  if (result.outcome === "exists") return NextResponse.json({ error: "exists", message: `@${handle} is already added.` }, { status: 409 });
  return NextResponse.json({ account: result.account, reels: result.reels }, { status: 201 });
});
