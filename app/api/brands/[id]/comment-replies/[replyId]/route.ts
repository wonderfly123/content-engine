/**
 * POST /api/brands/[id]/comment-replies/[replyId]: { action: "send", text? } | { action: "dismiss" } -> { activity }.
 * Brand admins only, and only on their brand's own rows.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireBrandAdmin } from "@/lib/auth/workspace";
import { dismissReply, ReplyActionError, sendReplyNow } from "@/lib/comment-replies/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string; replyId: string }> };

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send"), text: z.string().max(5000).optional() }),
  z.object({ action: z.literal("dismiss") }),
]);

export const POST = guard(async (req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const { id, replyId } = await params;
  const brand = await requireBrandAdmin(id);
  const parsed = actionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const ref = { brandId: brand.brandId, replyId };
  try {
    const activity = parsed.data.action === "send" ? await sendReplyNow({ ...ref, text: parsed.data.text, userId: brand.user.userId }) : await dismissReply(ref);
    return NextResponse.json({ activity });
  } catch (err) {
    if (err instanceof ReplyActionError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});
