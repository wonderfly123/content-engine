/**
 * GET /api/comments/[postId]
 *
 * The latest comments on a published Instagram post, newest first, asked of Instagram through the
 * brand's own connection (cached for a minute). See lib/analytics/post-comments.ts.
 */

import { NextResponse, type NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { getPostComments } from "@/lib/analytics/post-comments";
import { db } from "@/lib/db";
import { posts } from "@/lib/db/schema";
import { guard, requireOwned } from "@/lib/auth/workspace";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ postId: string }>;
}

export const GET = guard(async (_req: NextRequest, ctx: RouteContext) => {
  const { postId } = await ctx.params;
  const access = await requireOwned(posts, postId);

  const [row] = await db
    .select({ id: posts.id, brandId: posts.brandId, channel: posts.channel, externalPostId: posts.externalPostId })
    .from(posts)
    .where(and(eq(posts.id, postId), eq(posts.brandId, access.brandId)))
    .limit(1);
  if (!row) {
    return NextResponse.json(
      { data: null, error: { code: "not_found" } },
      { status: 404 },
    );
  }

  return NextResponse.json({ data: await getPostComments({ ...row, workspaceId: access.workspaceId }), error: null });
});
