/** Saves parsed webhook messages for every brand connected to the account they arrived on. */
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { getInstagramUsername } from "@/lib/analytics/instagram-engagement";
import { db } from "@/lib/db";
import { channelConnections, instagramConversations, instagramMessages } from "@/lib/db/schema";
import type { InstagramMessageEvent } from "./parse";

export interface StoreCounts {
  stored: number;
  deleted: number;
  /** Events for an account no brand is connected to. */
  unmatched: number;
  failed: number;
}

interface BrandTarget {
  brandId: string;
  accessToken: string;
}
interface NewConversation {
  id: string;
  participantId: string;
  accessToken: string;
}

async function brandsForAccount(igAccountId: string): Promise<BrandTarget[]> {
  return db
    .select({ brandId: channelConnections.brandId, accessToken: channelConnections.accessToken })
    .from(channelConnections)
    .where(
      and(
        eq(channelConnections.channel, "instagram"),
        eq(channelConnections.status, "connected"),
        or(eq(channelConnections.externalAccountId, igAccountId), sql`${channelConnections.metaJson}->>'igBusinessId' = ${igAccountId}`),
      ),
    );
}

async function markDeleted(brandId: string, mid: string): Promise<void> {
  const ofBrand = db.select({ id: instagramConversations.id }).from(instagramConversations).where(eq(instagramConversations.brandId, brandId));
  await db
    .update(instagramMessages)
    .set({ deletedAt: new Date(), text: "" })
    .where(and(eq(instagramMessages.mid, mid), inArray(instagramMessages.conversationId, ofBrand)));
}

/** Returns the conversation's id when this call created it. */
async function saveMessage(brandId: string, e: InstagramMessageEvent): Promise<string | null> {
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(instagramConversations)
      .values({ brandId, igAccountId: e.igAccountId, participantId: e.participantId, lastMessageAt: e.sentAt, lastMessageFromUs: e.fromUs })
      .onConflictDoNothing()
      .returning({ id: instagramConversations.id });
    let conversationId = created?.id;
    if (!conversationId) {
      const at = sql`${e.sentAt.toISOString()}::timestamptz`;
      // Deliveries can arrive out of order: only a newer message moves the conversation forward.
      const [row] = await tx
        .update(instagramConversations)
        .set({
          lastMessageAt: sql`greatest(${instagramConversations.lastMessageAt}, ${at})`,
          lastMessageFromUs: sql`case when ${at} > ${instagramConversations.lastMessageAt} then ${e.fromUs}::boolean else ${instagramConversations.lastMessageFromUs} end`,
          updatedAt: new Date(),
        })
        .where(and(eq(instagramConversations.brandId, brandId), eq(instagramConversations.participantId, e.participantId)))
        .returning({ id: instagramConversations.id });
      conversationId = row!.id;
    }
    await tx
      .insert(instagramMessages)
      .values({ conversationId, mid: e.mid, fromUs: e.fromUs, text: e.text, attachmentTypes: e.attachmentTypes, sentAt: e.sentAt })
      .onConflictDoNothing();
    return created?.id ?? null;
  });
}

/** A database error's code only: its message can carry the query's values, which include message text. */
const errorCode = (err: unknown): string => {
  const e = err as { code?: string; cause?: { code?: string }; name?: string };
  return e?.cause?.code ?? e?.code ?? e?.name ?? "unknown";
};

export async function storeInstagramMessages(events: InstagramMessageEvent[]): Promise<StoreCounts> {
  const counts: StoreCounts = { stored: 0, deleted: 0, unmatched: 0, failed: 0 };
  const targets = new Map<string, BrandTarget[]>();
  const created: NewConversation[] = [];
  for (const e of events) {
    try {
      let brands = targets.get(e.igAccountId);
      if (!brands) targets.set(e.igAccountId, (brands = await brandsForAccount(e.igAccountId)));
      if (brands.length === 0) counts.unmatched++;
      for (const { brandId, accessToken } of brands) {
        if (e.deleted) {
          await markDeleted(brandId, e.mid);
          counts.deleted++;
        } else {
          const id = await saveMessage(brandId, e);
          if (id) created.push({ id, participantId: e.participantId, accessToken });
          counts.stored++;
        }
      }
    } catch (err) {
      counts.failed++;
      console.error("instagram webhook could not save a message:", errorCode(err));
    }
  }
  // After every message is saved, so a slow lookup cannot lose one. Best effort: the name stays null on any failure.
  await Promise.all(
    created.map(async (c) => {
      try {
        const username = await getInstagramUsername({ userId: c.participantId, accessToken: c.accessToken });
        if (username) await db.update(instagramConversations).set({ participantUsername: username }).where(eq(instagramConversations.id, c.id));
      } catch {
        // Instagram would not say who it is.
      }
    }),
  );
  return counts;
}
