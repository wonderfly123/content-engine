/**
 * POST /api/brands/[id]/comment-replies/bulk: { action: "send", ids } | { action: "send", all: true, until? }
 * -> { results, sent, failed, skipped, remaining }. Brand admins only, and only on their brand's own rows.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireBrandAdmin } from "@/lib/auth/workspace";
import { ReplyActionError } from "@/lib/comment-replies/admin";
import { sendDrafts } from "@/lib/comment-replies/bulk";
import { BULK_MAX } from "@/lib/comment-replies/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

const bulkSchema = z.union([
  z.object({ action: z.literal("send"), ids: z.array(z.string().max(100)).min(1).max(BULK_MAX) }).strict(),
  z.object({ action: z.literal("send"), all: z.literal(true), until: z.string().datetime().optional() }).strict(),
]);

export const POST = guard(async (req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const brand = await requireBrandAdmin((await params).id);
  const parsed = bulkSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { data } = parsed;
  const target = "ids" in data ? { ids: data.ids } : { until: data.until ? new Date(data.until) : undefined };
  try {
    return NextResponse.json(await sendDrafts({ brandId: brand.brandId, userId: brand.user.userId, ...target }));
  } catch (err) {
    if (err instanceof ReplyActionError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});
