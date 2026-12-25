import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  delete process.env.APP_URL;
  delete process.env.MODAL_EDITOR_URL;
  return { current: null as unknown };
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

import { CHATS_DISABLED, brandChatsEnabled, requireChats } from "../chats";
import { AccessError } from "../workspace";
import { requireConversation } from "@/lib/conversations/access";
import { handleInbound } from "@/lib/conversations/handle";
import * as conversationsRoute from "@/app/api/conversations/route";
import * as messagesRoute from "@/app/api/conversations/[id]/messages/route";
import * as uploadsRoute from "@/app/api/conversations/[id]/uploads/route";
import * as chatsRoute from "@/app/api/brands/[id]/chats/route";

let db: TestDb;
let a: Seeded;
const EDITOR = "00000000-0000-4000-8000-0000000000cc";

const setChats = (value: boolean | undefined) =>
  db.update(schema.brands).set({ settingsJson: value === undefined ? {} : { chatsEnabled: value } }).where(eq(schema.brands.id, a.brandId));
const as = (user: Access | null) => {
  state.current = user;
};
const json = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  as(a.user);
});

describe("requireChats", () => {
  it("refuses a brand that never had Chats turned on", async () => {
    await setChats(undefined);
    await expect(requireChats({ brandId: a.brandId })).rejects.toMatchObject({ status: 403, message: CHATS_DISABLED });
  });

  it("allows a brand with Chats on, or no brand yet", async () => {
    await setChats(true);
    await expect(requireChats({ brandId: a.brandId })).resolves.toBeUndefined();
    await expect(requireChats({ brandId: null })).resolves.toBeUndefined();
  });

  it("refuses a brand with Chats off: 403 chats_disabled", async () => {
    await setChats(false);
    expect(await brandChatsEnabled(a.brandId)).toBe(false);
    await expect(requireChats({ brandId: a.brandId })).rejects.toMatchObject({ status: 403, message: CHATS_DISABLED });
  });

  it("requireConversation refuses a thread of a brand with Chats off, and keeps the thread", async () => {
    await db.update(schema.conversations).set({ brandId: a.brandId }).where(eq(schema.conversations.id, a.conversationId));
    await expect(requireConversation(a.conversationId)).resolves.toBeTruthy();
    await setChats(false);
    await expect(requireConversation(a.conversationId)).rejects.toBeInstanceOf(AccessError);
    const [kept] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, a.conversationId));
    expect(kept).toBeTruthy();
    await setChats(true);
    await expect(requireConversation(a.conversationId)).resolves.toBeTruthy();
  });
});

describe("routes with Chats off", () => {
  it("POST /api/conversations (new reel) is refused, and nothing is created", async () => {
    await setChats(false);
    const before = await db.select().from(schema.conversations);
    const res = await conversationsRoute.POST(json("/api/conversations", "POST", { brandId: a.brandId, kind: "reel" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: CHATS_DISABLED });
    expect(await db.select().from(schema.conversations)).toHaveLength(before.length);
  });

  it("GET /api/conversations (the thread list) is refused", async () => {
    await setChats(false);
    const res = await conversationsRoute.GET(json(`/api/conversations?brandId=${a.brandId}`, "GET"));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: CHATS_DISABLED });
  });

  it("POST /api/conversations/[id]/messages (continue an edit) is refused, and stores nothing", async () => {
    await db.update(schema.conversations).set({ brandId: a.brandId, kind: "reel" }).where(eq(schema.conversations.id, a.conversationId));
    await setChats(false);
    const before = await db.select().from(schema.conversationMessages);
    const res = await messagesRoute.POST(json(`/api/conversations/${a.conversationId}/messages`, "POST", { body: "make it shorter" }), ctx(a.conversationId));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: CHATS_DISABLED });
    expect(await db.select().from(schema.conversationMessages)).toHaveLength(before.length);
  });

  it("POST /api/conversations/[id]/uploads (a chat clip) is refused", async () => {
    await db.update(schema.conversations).set({ brandId: a.brandId }).where(eq(schema.conversations.id, a.conversationId));
    await setChats(false);
    const res = await uploadsRoute.POST(json(`/api/conversations/${a.conversationId}/uploads`, "POST", {}), ctx(a.conversationId));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: CHATS_DISABLED });
  });

  it("the same calls work with Chats on", async () => {
    await setChats(true);
    const res = await conversationsRoute.GET(json(`/api/conversations?brandId=${a.brandId}`, "GET"));
    expect(res.status).toBe(200);
  });
});

describe("texting with Chats off", () => {
  it("says it is off and starts nothing", async () => {
    await setChats(false);
    const before = await db.select().from(schema.conversations);
    const result = await handleInbound({ workspaceId: a.workspaceId, userId: a.user.userId, channel: "sms", body: "new reel", allowedBrandIds: [a.brandId] });
    expect(result).toEqual({ conversationId: null, reply: "Chats are turned off for this brand." });
    expect(await db.select().from(schema.conversations)).toHaveLength(before.length);
  });

  it("never writes into an existing thread of that brand", async () => {
    await db.update(schema.conversations).set({ brandId: a.brandId, kind: "reel" }).where(eq(schema.conversations.id, a.conversationId));
    await setChats(false);
    const before = await db.select().from(schema.conversationMessages);
    const result = await handleInbound({ workspaceId: a.workspaceId, userId: a.user.userId, channel: "sms", body: "make it shorter" });
    expect(result.reply).toBe("Chats are turned off for this brand.");
    expect(await db.select().from(schema.conversationMessages)).toHaveLength(before.length);
    const [thread] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, a.conversationId));
    expect(thread.status).toBe("open");
  });
});

describe("PATCH /api/brands/[id]/chats", () => {
  const patch = (enabled: unknown, brandId = a.brandId) => chatsRoute.PATCH(json(`/api/brands/${brandId}/chats`, "PATCH", { enabled }), ctx(brandId));
  const get = () => chatsRoute.GET(json(`/api/brands/${a.brandId}/chats`, "GET"), ctx(a.brandId));
  const editor: Access = { userId: EDITOR, email: "editor@test", role: "user", status: "active", flags: [] };
  // Nekter Support belongs to no organization here: the switch does not depend on membership.
  const support: Access = { userId: "00000000-0000-4000-8000-0000000000ee", email: "support@test", role: "support", status: "active", flags: [] };

  beforeEach(async () => {
    await setChats(undefined);
    await db.insert(schema.workspaceMembers).values({ workspaceId: a.workspaceId, userId: EDITOR, role: "editor" });
  });

  it("lets Nekter Support turn it on and off, keeping the other settings", async () => {
    await db.update(schema.brands).set({ settingsJson: { rawClipRetention: "7d" } }).where(eq(schema.brands.id, a.brandId));
    as(support);
    expect(await (await patch(true)).json()).toEqual({ enabled: true, canEdit: true });
    const [on] = await db.select().from(schema.brands).where(eq(schema.brands.id, a.brandId));
    expect(on.settingsJson).toEqual({ rawClipRetention: "7d", chatsEnabled: true });
    expect(await (await patch(false)).json()).toEqual({ enabled: false, canEdit: true });
    expect(await brandChatsEnabled(a.brandId)).toBe(false);
  });

  it("answers Nekter Support 404 for a brand that does not exist and 400 for a bad body", async () => {
    as(support);
    expect((await patch(true, "11111111-1111-4111-8111-111111111111")).status).toBe(404);
    expect((await patch(true, "nope")).status).toBe(404);
    expect((await patch("no")).status).toBe(400);
  });

  it.each([
    ["an organization admin", () => a.user],
    ["an editor", () => editor],
  ])("refuses %s (403) and changes nothing", async (_who, user) => {
    as(user());
    expect((await patch(true)).status).toBe(403);
    expect(await brandChatsEnabled(a.brandId)).toBe(false);
  });

  it("lets the organization's own people read it, read-only", async () => {
    expect(await (await get()).json()).toEqual({ enabled: false, canEdit: false });
  });

  it("refuses anyone not in the organization (404)", async () => {
    as({ userId: "00000000-0000-4000-8000-0000000000dd", email: "x@test", role: "user", status: "active", flags: [] });
    expect((await patch(true)).status).toBe(404);
  });
});
