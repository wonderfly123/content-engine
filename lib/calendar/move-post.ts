import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { posts, reelCuts } from "@/lib/db/schema";

export type MovedPost = { ok: true; post: typeof posts.$inferSelect } | { ok: false; reason: "not_found" | "not_queued" };

/**
 * Moves a queued post to another time, and the cut it was made from (if any) with it: the Calendar's drag and Change
 * time (PATCH /api/posts/[id]). Locks the cut before the post, as an edit in place does (lib/reels/schedule-edit.ts).
 */
export async function movePost(brandId: string, postId: string, when: Date): Promise<MovedPost> {
  return db.transaction(async (tx): Promise<MovedPost> => {
    const cuts = await tx.select().from(reelCuts).where(and(eq(reelCuts.brandId, brandId), sql`${reelCuts.cut}->>'postId' = ${postId}`)).for("update");
    const mine = and(eq(posts.id, postId), eq(posts.brandId, brandId));
    const [post] = await tx.select({ status: posts.status }).from(posts).where(mine).for("update");
    if (!post) return { ok: false, reason: "not_found" };
    if (post.status !== "queued") return { ok: false, reason: "not_queued" };
    const now = new Date();
    const [moved] = await tx.update(posts).set({ scheduledFor: when, updatedAt: now }).where(mine).returning();
    for (const row of cuts) {
      if (row.cut.stage !== "scheduled") continue;
      await tx.update(reelCuts).set({ cut: { ...row.cut, scheduledFor: when.toISOString(), updatedAt: now.toISOString() }, updatedAt: now }).where(eq(reelCuts.id, row.id));
    }
    return { ok: true, post: moved };
  });
}
