/**
 * "It's live": when a post made from a conversation publishes, the thread gets the link.
 * Registered at module load; the publish cron route imports this file (app/api/cron/publish/route.ts).
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { onPostPublished, type PublishedPost } from "@/lib/pipelines/published-hooks";
import { addMessage } from "./store";

export async function tellThreadsItsLive(post: PublishedPost): Promise<void> {
  for (const id of post.conversationIds) {
    const [thread] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, id)).limit(1);
    if (!thread) continue;
    const body = post.externalUrl ? `It's live: ${post.externalUrl}` : "It's live on Instagram.";
    await addMessage({ conversationId: thread.id, direction: "out", body });
  }
}

onPostPublished(tellThreadsItsLive);
