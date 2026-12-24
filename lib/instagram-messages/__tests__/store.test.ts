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
    const migration = readFileSync(path.resolve(__dirname, "../../../drizzle/0037_instagram_messages.sql"), "utf8");
    const statements = migration.replace(/^--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
    for (const statement of [...statements, ...statements]) await db.execute(sql.raw(statement));
    const brandId = await brand("gamma");
    await storeInstagramMessages([message({ mid: "m9" })]);
    expect((await read(brandId)).conversations).toHaveLength(1);
  });
});
