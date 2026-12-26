/** Who may read and change comment replies. The other organization's attempts are in separation.test.ts. */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { user: null as unknown };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("./separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.user }));

import { db as appDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { GET, PUT } from "../brands/[id]/comment-replies/route";
import { POST } from "../brands/[id]/comment-replies/[replyId]/route";
import { seedCommentReply, seedWorkspace, type Seeded, type TestDb } from "./separation/world";

const db = appDb as unknown as TestDb;
let owner: Seeded;
let other: Seeded;

const editor = { userId: "00000000-0000-4000-8000-00000000000e", email: "e@example.test", role: "user", status: "active", flags: [] };
const request = (method: string, body?: unknown) => new NextRequest("http://localhost/x", { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const of = (id: string, replyId = "") => ({ params: Promise.resolve({ id, replyId }) });

beforeEach(async () => {
  if (owner) return;
  owner = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  other = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  await db.insert(schema.workspaceMembers).values({ workspaceId: owner.workspaceId, userId: editor.userId, role: "editor" });
  await seedCommentReply(db, owner, "Alpha");
  await seedCommentReply(db, other, "Beta");
});

describe("comment replies routes", () => {
  it("lets any member read, and only a brand admin change", async () => {
    state.user = editor;
    const read = await GET(request("GET"), of(owner.brandId));
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ settings: { enabled: false, mode: "review", guidance: "" }, canEdit: false, activity: [{ status: "drafted" }] });
    expect((await PUT(request("PUT", { enabled: true }), of(owner.brandId))).status).toBe(403);
    expect((await POST(request("POST", { action: "dismiss" }), of(owner.brandId, owner.commentReplyId))).status).toBe(403);
  });

  it("lets a brand admin turn it on even while something is missing", async () => {
    state.user = owner.user;
    const res = await PUT(request("PUT", { enabled: true, mode: "auto" }), of(owner.brandId));
    const body = await res.json();
    expect(body).toMatchObject({ settings: { enabled: true, mode: "auto" }, canEdit: true });
    expect(body.blocker).toEqual(expect.any(String));
    expect((await PUT(request("PUT", { mode: "shout" }), of(owner.brandId))).status).toBe(400);
  });

  it("refuses another brand's reply id", async () => {
    state.user = owner.user;
    expect((await POST(request("POST", { action: "dismiss" }), of(owner.brandId, other.commentReplyId))).status).toBe(404);
    const res = await POST(request("POST", { action: "dismiss" }), of(owner.brandId, owner.commentReplyId));
    expect(await res.json()).toMatchObject({ activity: { status: "skipped", reason: "Dismissed." } });
  });
});
