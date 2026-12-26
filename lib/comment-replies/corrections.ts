/** What a brand's people have taught by editing and dismissing drafts, for the next prompt. Server only. */
import { and, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { instagramCommentReplies as replies } from "@/lib/db/schema";

export const DISMISSED = "Dismissed.";

export interface Correction {
  comment: string;
  /** What Nekter had written; null when a person wrote the reply from nothing. */
  draft: string | null;
  sent: string;
}

/** Sent by a person, in words that are not just the draft they were given. */
export function isCorrection(row: { status: string; sentBy: string | null; draftText: string | null; replyText: string | null }): boolean {
  if (row.status !== "sent" || row.sentBy === null || !row.replyText) return false;
  return row.draftText === null || row.draftText.trim() !== row.replyText.trim();
}

/** The brand's newest replies a person wrote or changed, at most 8. */
export async function recentCorrections(brandId: string): Promise<Correction[]> {
  const rows = await db
    .select()
    .from(replies)
    .where(
      and(
        eq(replies.brandId, brandId),
        eq(replies.status, "sent"),
        isNotNull(replies.sentBy),
        or(isNull(replies.draftText), sql`${replies.draftText} is distinct from ${replies.replyText}`),
      ),
    )
    .orderBy(desc(replies.sentAt))
    .limit(40);
  return rows
    .filter(isCorrection)
    .slice(0, 8)
    .map((r) => ({ comment: r.commentText, draft: r.draftText, sent: r.replyText! }));
}

/** The newest drafts a person dismissed, at most 5. */
export async function rejectedDrafts(brandId: string): Promise<string[]> {
  const rows = await db
    .select({ draft: replies.draftText })
    .from(replies)
    .where(and(eq(replies.brandId, brandId), eq(replies.status, "skipped"), eq(replies.reason, DISMISSED), isNotNull(replies.draftText)))
    .orderBy(desc(replies.updatedAt))
    .limit(5);
  return rows.map((r) => r.draft!);
}
