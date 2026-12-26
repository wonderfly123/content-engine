/** GET: whether TikTok is set up here and connected for a brand (any member). DELETE: disconnect it (a brand admin's). */
import { NextResponse, type NextRequest } from "next/server";
import { guard, requireBrand, requireBrandAdmin } from "@/lib/auth/workspace";
import { disconnectTikTok, tiktokAccountStatus } from "@/lib/connections/tiktok-account";
import { db } from "@/lib/db";
import { events } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = guard(async (req: NextRequest) => {
  const { brandId } = await requireBrand(req.nextUrl.searchParams.get("brandId"));
  return NextResponse.json(await tiktokAccountStatus(brandId));
});

export const DELETE = guard(async (req: NextRequest) => {
  const { brandId } = await requireBrandAdmin(req.nextUrl.searchParams.get("brandId"));
  const problem = await disconnectTikTok(brandId);
  if (problem) return NextResponse.json({ error: problem }, { status: 409 });
  await db.insert(events).values({ entityType: "brand", entityId: brandId, brandId, actor: "user", note: "Disconnected TikTok" });
  return NextResponse.json({ ok: true });
});
