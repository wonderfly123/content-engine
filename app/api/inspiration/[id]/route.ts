import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { inspirationAccounts } from "@/lib/db/schema";
import { approveInspirationAccount, removeInspirationAccount } from "@/lib/inspiration/accounts";

export const runtime = "nodejs";
export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ id: string }>;
}

const patchSchema = z.object({ status: z.literal("approved") });

/** PATCH /api/inspiration/[id] { status: "approved" }: approves a suggestion and reads its reels. */
export const PATCH = guard(async (req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  const { brandId } = await requireOwned(inspirationAccounts, id);
  const result = await approveInspirationAccount(brandId, id);
  if (!result) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json(result);
});

/** DELETE /api/inspiration/[id]: removes the account and its reels. */
export const DELETE = guard(async (_req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const { brandId } = await requireOwned(inspirationAccounts, id);
  if (!(await removeInspirationAccount(brandId, id))) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ deleted: true });
});
