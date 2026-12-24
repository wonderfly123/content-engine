/** Saved Instagram conversations of one brand, for the connector's list_direct_messages tool. */
import { and, desc, eq, gte, isNull, min } from "drizzle-orm";
import { db } from "@/lib/db";
import { instagramConversations, instagramMessages } from "@/lib/db/schema";

export interface SavedMessage {
  fromUs: boolean;
  text: string;
  attachmentTypes: string[];
  sentAt: Date;
}

export interface SavedConversation {
  participantUsername: string | null;
  lastMessageAt: Date;
  lastMessageFromUs: boolean;
  /** Newest first, deleted ones left out. */
  messages: SavedMessage[];
}

/** When the first of the brand's conversations was saved, or null when none has been. */
export async function savingSince(brandId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: min(instagramConversations.createdAt) })
    .from(instagramConversations)
    .where(eq(instagramConversations.brandId, brandId));
  return row?.at ?? null;
}

export async function readSavedConversations(args: { brandId: string; since: Date; limit: number; messagesPerConversation: number }): Promise<{ conversations: SavedConversation[]; hasMore: boolean }> {
  const rows = await db
    .select()
    .from(instagramConversations)
    .where(and(eq(instagramConversations.brandId, args.brandId), gte(instagramConversations.lastMessageAt, args.since)))
    .orderBy(desc(instagramConversations.lastMessageAt))
    .limit(args.limit + 1);
  const conversations = await Promise.all(
    rows.slice(0, args.limit).map(async (c) => ({
      participantUsername: c.participantUsername,
      lastMessageAt: c.lastMessageAt,
      lastMessageFromUs: c.lastMessageFromUs,
      messages: await db
        .select({ fromUs: instagramMessages.fromUs, text: instagramMessages.text, attachmentTypes: instagramMessages.attachmentTypes, sentAt: instagramMessages.sentAt })
        .from(instagramMessages)
        .where(and(eq(instagramMessages.conversationId, c.id), isNull(instagramMessages.deletedAt)))
        .orderBy(desc(instagramMessages.sentAt))
        .limit(args.messagesPerConversation),
    })),
  );
  return { conversations, hasMore: rows.length > args.limit };
}
