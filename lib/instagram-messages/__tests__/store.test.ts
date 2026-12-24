/** The webhook's writes and the tool's reads against the in-memory database the separation tests use. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});

import { db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import type { InstagramMessageEvent } from "../parse";
import type { InstagramCommentEvent, InstagramStoryInsightEvent } from "../parse-changes";
import { readSavedConversations, savingSince } from "../read";
import { storeInstagramMessages } from "../store";

afterEach(() => vi.unstubAllGlobals());

const message = (over: Partial<InstagramMessageEvent>): InstagramMessageEvent => ({ igAccountId: "178", participantId: "900", mid: "m1", fromUs: false, text: "hi", attachmentTypes: [], deleted: false, sentAt: new Date("2026-12-20T10:00:00Z"), ...over });

async function brand(slug: string): Promise<string> {
  const [ws] = await db.insert(schema.workspaces).values({ name: slug }).returning();
  const [row] = await db.insert(schema.brands).values({ workspaceId: ws!.id, name: slug, slug, status: "active" }).returning();
  await db.insert(schema.channelConnections).values({ brandId: row!.id, channel: "instagram", externalAccountId: "page-side-id", accessToken: "tok", metaJson: { igBusinessId: "178" } });
  return row!.id;
}

const receivedAt = new Date("2026-12-20T10:00:00Z");
const comment: InstagramCommentEvent = { igAccountId: "178", commentId: "c1", mediaId: "p1", mediaProductType: "REELS", parentCommentId: null, fromId: "900", fromUsername: "someone", text: "nice", fromUs: false, receivedAt };
const story: InstagramStoryInsightEvent = { igAccountId: "178", mediaId: "s1", impressions: 10, reach: 8, tapsForward: 1, tapsBack: 0, exits: 2, replies: 0, receivedAt };
const mention = (commentId: string | null) => ({ igAccountId: "178", mediaId: "p1", commentId, receivedAt });

/** Runs a migration file twice, over whatever pushSchema made. */
async function migrateTwice(file: string): Promise<void> {
  const migration = readFileSync(path.resolve(__dirname, "../../../drizzle", file), "utf8");
  const statements = migration.replace(/^--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
  for (const statement of [...statements, ...statements]) await db.execute(sql.raw(statement));
}

const read = (brandId: string) => readSavedConversations({ brandId, since: new Date(0), limit: 20, messagesPerConversation: 10 });

describe("saving Instagram messages", () => {
  it("stores once per brand, keeps the newest as last, honours deletions, and survives a failed name lookup", async () => {
    const lookup = vi.fn(async (_url: string) => new Response(JSON.stringify({ username: "planner" })));
    vi.stubGlobal("fetch", lookup);
    const first = await brand("alpha");
    const second = await brand("beta");
    expect(await savingSince(first)).toBeNull();

    const newer = message({ mid: "m2", fromUs: true, text: "yes", sentAt: new Date("2026-12-21T10:00:00Z") });
    await storeInstagramMessages([newer]);
    await storeInstagramMessages([message({}), newer]);
    for (const id of [first, second]) {
      const { conversations } = await read(id);
      expect(conversations).toHaveLength(1);
      expect(conversations[0]).toMatchObject({ participantUsername: "planner", lastMessageFromUs: true, lastMessageAt: newer.sentAt });
      expect(conversations[0]!.messages.map((m) => m.text)).toEqual(["yes", "hi"]);
    }
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(await savingSince(first)).toBeInstanceOf(Date);

    expect(await storeInstagramMessages([message({ deleted: true }), message({ mid: "never-seen", deleted: true })])).toMatchObject({ stored: 0, failed: 0 });
    expect((await read(first)).conversations[0]!.messages.map((m) => m.text)).toEqual(["yes"]);
    const rows = await db.select().from(schema.instagramMessages).where(eq(schema.instagramMessages.mid, "m1"));
    expect(rows.map((r) => [r.text, r.deletedAt !== null])).toEqual([["", true], ["", true]]);

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("timeout"))));
    expect(await storeInstagramMessages([message({ participantId: "901", mid: "m3" })])).toMatchObject({ stored: 2, failed: 0 });
    expect(await storeInstagramMessages([message({ igAccountId: "nobody", mid: "m4" })])).toMatchObject({ stored: 0, unmatched: 1 });
  });

  it("has a migration that creates the tables and can be run again", async () => {
    await db.execute(sql.raw("DROP TABLE instagram_messages, instagram_conversations"));
    await migrateTwice("0037_instagram_messages.sql");
    const brandId = await brand("gamma");
    await storeInstagramMessages([message({ mid: "m9" })]);
    expect((await read(brandId)).conversations).toHaveLength(1);
  });
});

describe("saving comments, mentions and story insights", () => {
  const ofBrand = async (brandId: string) => ({
    comments: await db.select().from(schema.instagramCommentEvents).where(eq(schema.instagramCommentEvents.brandId, brandId)),
    mentions: await db.select().from(schema.instagramMentions).where(eq(schema.instagramMentions.brandId, brandId)),
    stories: await db.select().from(schema.instagramStoryInsights).where(eq(schema.instagramStoryInsights.brandId, brandId)),
  });

  it("stores each once, with the story's numbers from the latest delivery", async () => {
    const brandId = await brand("delta");
    const changes = { comments: [comment], mentions: [mention(null), mention("c1")], stories: [story] };
    await storeInstagramMessages([], changes);
    const later = new Date("2026-12-21T10:00:00Z");
    expect(await storeInstagramMessages([], { ...changes, stories: [{ ...story, impressions: 25, exits: null, receivedAt: later }] })).toMatchObject({ failed: 0 });
    const saved = await ofBrand(brandId);
    expect(saved.comments).toHaveLength(1);
    expect(saved.comments[0]).toMatchObject({ commentId: "c1", text: "nice", fromUsername: "someone" });
    expect(saved.mentions.map((m) => m.commentId).sort()).toEqual(["c1", null]);
    expect(saved.stories).toHaveLength(1);
    expect(saved.stories[0]).toMatchObject({ impressions: 25, reach: 8, exits: null, receivedAt: later });
    expect(await storeInstagramMessages([], { comments: [{ ...comment, igAccountId: "nobody" }] })).toMatchObject({ comments: 0, unmatched: 1 });
  });

  it("has a migration that creates the tables and can be run again", async () => {
    await db.execute(sql.raw("DROP TABLE instagram_comment_events, instagram_mentions, instagram_story_insights"));
    await migrateTwice("0038_instagram_events.sql");
    const brandId = await brand("epsilon");
    const changes = { comments: [comment], mentions: [mention(null)], stories: [story] };
    await storeInstagramMessages([], changes);
    expect(await storeInstagramMessages([], changes)).toMatchObject({ failed: 0 });
    const saved = await ofBrand(brandId);
    expect([saved.comments.length, saved.mentions.length, saved.stories.length]).toEqual([1, 1, 1]);
  });
});
