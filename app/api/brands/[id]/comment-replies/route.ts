/**
 * /api/brands/[id]/comment-replies: Settings > Comment replies.
 *   GET -> settings, why replies cannot go out (if so), and recent activity. Any member of the brand.
 *          With ?through=<replyId>: the first page reaches down to that comment (at most 500).
 *          With ?cursor= (a page's nextCursor): only { activity, nextCursor } for the older comments.
 *   PUT -> { enabled?, mode?, guidance? }, answering the same as GET. Brand admins only.
 */
import { NextResponse, type NextRequest } from "next/server";
import { atLeast } from "@/lib/auth/roles";
import { guard, requireBrand, requireBrandAdmin } from "@/lib/auth/workspace";
import { commentRepliesResponse, listReplyActivity, ReplyActionError } from "@/lib/comment-replies/admin";
import { saveCommentReplySettings, settingsChangeSchema } from "@/lib/comment-replies/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = guard(async (req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const brand = await requireBrand((await params).id);
  const cursor = req.nextUrl.searchParams.get("cursor");
  const through = req.nextUrl.searchParams.get("through");
  if (cursor === null) return NextResponse.json(await commentRepliesResponse(brand.brandId, atLeast(brand.role, "brand_admin"), through));
  try {
    return NextResponse.json(await listReplyActivity(brand.brandId, cursor));
  } catch (err) {
    if (err instanceof ReplyActionError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
});

export const PUT = guard(async (req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const brand = await requireBrandAdmin((await params).id);
  const parsed = settingsChangeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid request" }, { status: 400 });
  await saveCommentReplySettings(brand.brandId, parsed.data);
  return NextResponse.json(await commentRepliesResponse(brand.brandId, true));
});
