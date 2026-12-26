import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  delete process.env.APP_URL;
  return { current: null as unknown };
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));

import { requireConversation } from "../access";
import { handleInbound, ThreadClosedError } from "../handle";
import { listMessages, listThreads } from "../store";
import { publishDuePosts } from "@/lib/pipelines/publish";

let db: TestDb;
let a: Seeded;
let b: Seeded;

const threads = (workspaceId: string) => db.select().from(schema.conversations).where(eq(schema.conversations.workspaceId, workspaceId));
const openThreads = (workspaceId: string) =>
  db.select().from(schema.conversations).where(and(eq(schema.conversations.workspaceId, workspaceId), eq(schema.conversations.status, "open")));
const messages = (conversationId: string) =>
  db.select().from(schema.conversationMessages).where(eq(schema.conversationMessages.conversationId, conversationId)).orderBy(schema.conversationMessages.createdAt, schema.conversationMessages.direction);

/** A message typed into a thread (the seeded one by default); no thread id is the New reel / New story buttons. */
const say = (who: Seeded, body: string, threadId: string | undefined = who.conversationId) =>
  handleInbound({ workspaceId: who.workspaceId, userId: who.user.userId, body, threadId, origin: "https://app.test" });
const start = (who: Seeded, body: string) => handleInbound({ workspaceId: who.workspaceId, userId: who.user.userId, body, origin: "https://app.test" });

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  state.current = null;
});

describe("several videos at once", () => {
  it("new reel opens another thread and leaves the first one open", async () => {
    const result = await start(a, "new reel");
    expect(result.conversationId).not.toBe(a.conversationId);
    const [old] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, a.conversationId));
    expect(old.status).toBe("open");
    const open = await openThreads(a.workspaceId);
    expect(open).toHaveLength(2);
    expect(open.find((t) => t.id === result.conversationId)).toMatchObject({ kind: "reel", brandId: a.brandId, startedVia: "app" });
    expect(result.reply).toBe("New reel for Alpha brand started. Add your clips with the paperclip below, or drop them in.");
  });
});

describe("routing", () => {
  it("puts an ordinary message in the thread and hands it to the editor seam", async () => {
    const result = await say(a, "make it shorter");
    expect(result.conversationId).toBe(a.conversationId);
    expect(result.reply).toMatch(/editor isn't connected yet/);
    const rows = await messages(a.conversationId);
    expect(rows.map((m) => [m.direction, m.channel, m.body])).toEqual([
      ["in", "app", "Alpha message"],
      ["in", "app", "make it shorter"],
      ["out", "app", result.reply],
    ]);
  });

  it("opens a thread and asks Reel or story?, then asks the brand once and remembers the answer", async () => {
    await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Windansea Coconuts", slug: "windansea-coconuts", status: "active", settingsJson: { chatsEnabled: true } });

    const first = await start(a, "hello there");
    expect(first.conversationId).not.toBe(a.conversationId);
    expect(first.reply).toMatch(/Reel or story\?$/);

    const second = await say(a, "reel", first.conversationId!);
    expect(second.conversationId).toBe(first.conversationId);
    expect(second.reply).toBe("Got it. Which brand: Alpha brand or Windansea Coconuts?");

    const third = await say(a, "windandsea", first.conversationId!);
    expect(third.reply).toContain("Got it: a reel for Windansea Coconuts.");
    const [thread] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, first.conversationId!));
    expect(thread.kind).toBe("reel");
    expect(thread.brandId).not.toBeNull();
    expect(thread.brandId).not.toBe(a.brandId);
  });

  it("asks which brand only once per thread", async () => {
    await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Other", slug: "other", status: "active", settingsJson: { chatsEnabled: true } });
    const started = await start(a, "new story");
    expect(started.reply).toContain("Which brand: Alpha brand or Other?");
    const next = await say(a, "use the beach clip", started.conversationId!);
    expect(next.reply).not.toContain("Which brand");
  });

  it("stores yes and replies that nothing is waiting", async () => {
    const result = await say(a, "yes");
    expect(result.reply).toBe("There's nothing waiting for your approval yet.");
    const rows = await messages(a.conversationId);
    expect(rows.at(-2)?.body).toBe("yes");
  });

  it("refuses a message into a closed thread, but takes new reel there", async () => {
    await db.update(schema.conversations).set({ status: "closed" });
    await expect(say(a, "shorter")).rejects.toBeInstanceOf(ThreadClosedError);
    const fresh = await say(a, "new story");
    expect(fresh.reply).toBe("New story for Alpha brand started. Add your clips with the paperclip below, or drop them in.");
  });
});

describe("old rows", () => {
  it("a thread and messages stored as sms still load, and new messages are stored as app", async () => {
    await db.update(schema.conversations).set({ startedVia: "sms" }).where(eq(schema.conversations.id, a.conversationId));
    await db.update(schema.conversationMessages).set({ channel: "sms" }).where(eq(schema.conversationMessages.conversationId, a.conversationId));
    expect((await listThreads(a.workspaceId, a.brandId, a.user.userId)).map((t) => t.id)).toEqual([a.conversationId]);
    await say(a, "make it shorter");
    expect((await listMessages(a.conversationId)).map((m) => m.channel)).toEqual(["sms", "app", "app"]);
  });
});

describe("publishing", () => {
  it("closes the thread linked to the post, recording why", async () => {
    await db.update(schema.posts).set({ status: "queued", scheduledFor: new Date(Date.now() - 60_000), publishedAt: null }).where(eq(schema.posts.id, a.postId));
    await db.update(schema.conversations).set({ postId: a.postId }).where(eq(schema.conversations.id, a.conversationId));
    const result = await publishDuePosts({
      db: db as never,
      getPublisherFor: () => ({ publish: async () => ({ externalId: "ig-1", url: "https://instagram.test/p/1" }) }) as never,
    });
    expect(result.published).toBe(1);
    const [thread] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, a.conversationId));
    expect(thread).toMatchObject({ status: "closed", closedReason: "published" });
    const [other] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, b.conversationId));
    expect(other.status).toBe("open");
  });
});

describe("separation", () => {
  it("never lands one workspace's message in another workspace's thread", async () => {
    const before = await messages(b.conversationId);
    await say(a, "make it shorter");
    await start(a, "new reel beta");
    expect(await messages(b.conversationId)).toEqual(before);
    expect(await threads(b.workspaceId)).toHaveLength(1);
    // Beta's brand is not a choice for Alpha: "new reel beta" stays on Alpha's own brand.
    expect((await openThreads(a.workspaceId)).every((t) => t.brandId === a.brandId)).toBe(true);
  });

  it("refuses a message aimed at another workspace's thread", async () => {
    await expect(say(a, "hi", b.conversationId)).rejects.toMatchObject({ status: 404 });
    state.current = { ...a.user } satisfies Access;
    await expect(requireConversation(b.conversationId)).rejects.toMatchObject({ status: 404 });
    await expect(requireConversation("not-a-uuid")).rejects.toMatchObject({ status: 404 });
    await expect(requireConversation(a.conversationId)).resolves.toMatchObject({ workspaceId: a.workspaceId });
  });
});
