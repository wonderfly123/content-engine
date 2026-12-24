/** Saves parsed webhook events (messages, comments, mentions, story insights) for every brand connected to the account they arrived on. */
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { getInstagramUsername } from "@/lib/analytics/instagram-engagement";
import { db } from "@/lib/db";
import { channelConnections, instagramCommentEvents, instagramConversations, instagramMentions, instagramMessages, instagramStoryInsights } from "@/lib/db/schema";
import type { InstagramMessageEvent } from "./parse";
import type { InstagramChangeEvents, InstagramCommentEvent, InstagramMentionEvent, InstagramStoryInsightEvent } from "./parse-changes";

export interface StoreCounts {
  stored: number;
  deleted: number;
  comments: number;
  mentions: number;
  stories: number;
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

async function saveComment(brandId: string, e: InstagramCommentEvent): Promise<void> {
  await db.insert(instagramCommentEvents).values({ brandId, ...e }).onConflictDoNothing();
}

async function saveMention(brandId: string, e: InstagramMentionEvent): Promise<void> {
  await db.insert(instagramMentions).values({ brandId, ...e }).onConflictDoNothing();
}

/** A later delivery for the same story overwrites the numbers. */
async function saveStoryInsight(brandId: string, e: InstagramStoryInsightEvent): Promise<void> {
  const { igAccountId, mediaId, ...latest } = e;
  await db
    .insert(instagramStoryInsights)
    .values({ brandId, igAccountId, mediaId, ...latest })
    .onConflictDoUpdate({
      target: [instagramStoryInsights.brandId, instagramStoryInsights.mediaId],
      set: { igAccountId, ...latest, updatedAt: new Date() },
    });
}

/** A database error's code only: its message can carry the query's values, which include message text. */
const errorCode = (err: unknown): string => {
  const e = err as { code?: string; cause?: { code?: string }; name?: string };
  return e?.cause?.code ?? e?.code ?? e?.name ?? "unknown";
};

export async function storeInstagramMessages(events: InstagramMessageEvent[], changes: Partial<InstagramChangeEvents> = {}): Promise<StoreCounts> {
  const counts: StoreCounts = { stored: 0, deleted: 0, comments: 0, mentions: 0, stories: 0, unmatched: 0, failed: 0 };
  const targets = new Map<string, BrandTarget[]>();
  const created: NewConversation[] = [];
  /** Runs `save` for every brand on the account; a failure is counted and does not stop the other events. */
  const forEachBrand = async (igAccountId: string, what: string, save: (target: BrandTarget) => Promise<void>) => {
    try {
      let brands = targets.get(igAccountId);
      if (!brands) targets.set(igAccountId, (brands = await brandsForAccount(igAccountId)));
      if (brands.length === 0) counts.unmatched++;
      for (const target of brands) await save(target);
    } catch (err) {
      counts.failed++;
      console.error(`instagram webhook could not save a ${what}:`, errorCode(err));
    }
  };
  for (const e of events) {
    await forEachBrand(e.igAccountId, "message", async ({ brandId, accessToken }) => {
      if (e.deleted) {
        await markDeleted(brandId, e.mid);
        counts.deleted++;
      } else {
        const id = await saveMessage(brandId, e);
        if (id) created.push({ id, participantId: e.participantId, accessToken });
        counts.stored++;
      }
    });
  }
  for (const e of changes.comments ?? []) {
    await forEachBrand(e.igAccountId, "comment", async ({ brandId }) => {
      await saveComment(brandId, e);
      counts.comments++;
    });
  }
  for (const e of changes.mentions ?? []) {
    await forEachBrand(e.igAccountId, "mention", async ({ brandId }) => {
      await saveMention(brandId, e);
      counts.mentions++;
    });
  }
  for (const e of changes.stories ?? []) {
    await forEachBrand(e.igAccountId, "story insight", async ({ brandId }) => {
      await saveStoryInsight(brandId, e);
      counts.stories++;
    });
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
