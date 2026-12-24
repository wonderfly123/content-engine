/**
 * The four roles on real routes (lib/auth/roles.ts): one route at each level is refused one role below and
 * allowed at the level, a Viewer can download an asset, and a Viewer cannot change one.
 *
 *   Organization admin: add a brand, people, AI keys, Claude connector switches
 *   Brand admin:        brand settings, approving, scheduling and posting, music, retention, permanent delete
 *   Editor:             everything else that writes
 *   Viewer:             look and download only
 */
import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";
import { CANNOT_APPROVE } from "@/lib/auth/roles";
import { NOTHING_TO_APPROVE } from "@/lib/conversations/router";
import { callRoute } from "./separation/call";
import { seedReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "./separation/world";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.R2_ACCOUNT_ID = "testaccount";
  process.env.R2_ACCESS_KEY_ID = "testkey";
  process.env.R2_SECRET_ACCESS_KEY = "testsecret";
  process.env.R2_BUCKET = "test-bucket";
  return { current: null as unknown };
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("./separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));
vi.mock("@/lib/auth/user-lookup", () => ({ findUserIdByEmail: async () => null, emailsFor: async () => new Map() }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

const OWNER = "00000000-0000-4000-8000-00000000000a";
const MEMBER = "00000000-0000-4000-8000-0000000000bb";
type Role = "organization_admin" | "brand_admin" | "editor" | "viewer";

let db: TestDb;
let org: Seeded;

async function actAs(role: Role): Promise<void> {
  await db.delete(schema.workspaceMembers).where(and(eq(schema.workspaceMembers.workspaceId, org.workspaceId), eq(schema.workspaceMembers.userId, MEMBER)));
  await db.insert(schema.workspaceMembers).values({ workspaceId: org.workspaceId, userId: MEMBER, role, brandIds: null });
  state.current = { userId: MEMBER, email: "member@example.test", role: "user", status: "active", flags: [] } satisfies Access;
}

const status = async (route: string, method: string, request: Parameters<typeof callRoute>[2] = {}) => (await callRoute(route, method, request)).status;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  vi.stubGlobal("fetch", async () => {
    throw new Error("the network is off in tests");
  });
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  org = await seedWorkspace(db, "Org", OWNER);
  state.current = null;
});

describe("Organization admin: add a brand", () => {
  it("a brand admin is refused, an organization admin may", async () => {
    await actAs("brand_admin");
    expect(await status("app/api/brands/route.ts", "POST", { body: { description: "A new brand for tests" } })).toBe(403);
    await actAs("organization_admin");
    expect(await status("app/api/brands/route.ts", "POST", { body: { description: "A new brand for tests" } })).toBe(201);
  });
  it("a brand admin is refused on the Claude connector switches", async () => {
    await actAs("brand_admin");
    expect(await status("app/api/workspace/mcp-access/route.ts", "PUT", { body: {} })).toBe(403);
  });
});

describe("Brand admin: brand settings", () => {
  const rename = { params: { id: "" }, body: { name: "Renamed" } };
  it("an editor is refused a rename, a brand admin may", async () => {
    rename.params.id = org.brandId;
    await actAs("editor");
    expect(await status("app/api/brands/[id]/route.ts", "PATCH", rename)).toBe(403);
    await actAs("brand_admin");
    expect(await status("app/api/brands/[id]/route.ts", "PATCH", rename)).toBe(200);
  });
  it("an editor may still change the description", async () => {
    await actAs("editor");
    expect(await status("app/api/brands/[id]/route.ts", "PATCH", { params: { id: org.brandId }, body: { description: "New words" } })).toBe(200);
  });
  it("an editor is refused clip retention and music, a brand admin may change retention", async () => {
    await actAs("editor");
    expect(await status("app/api/brands/[id]/storage/route.ts", "PUT", { params: { id: org.brandId }, body: { retention: "forever" } })).toBe(403);
    expect(await status("app/api/brands/[id]/music/route.ts", "PATCH", { params: { id: org.brandId }, body: { id: org.musicTrackId, active: false } })).toBe(403);
    await actAs("brand_admin");
    expect(await status("app/api/brands/[id]/music/route.ts", "PATCH", { params: { id: org.brandId }, body: { id: org.musicTrackId, active: false } })).toBe(200);
  });
  it("an editor is refused permanent delete", async () => {
    await actAs("editor");
    expect(await status("app/api/assets/purge/route.ts", "POST", { body: { brandId: org.brandId, assetIds: [org.assetId], confirm: true } })).toBe(403);
  });
});

describe("Brand admin: approving and scheduling", () => {
  beforeEach(async () => {
    await db.update(schema.drafts).set({ status: "pending_review" }).where(eq(schema.drafts.id, org.draftId));
  });
  it("an editor is refused approving a draft, a brand admin may", async () => {
    await actAs("editor");
    expect(await status("app/api/drafts/[id]/approve/route.ts", "POST", { params: { id: org.draftId } })).toBe(403);
    await actAs("brand_admin");
    expect(await status("app/api/drafts/[id]/approve/route.ts", "POST", { params: { id: org.draftId } })).toBe(200);
  });
  it("an editor may still edit the draft and say no to it", async () => {
    await actAs("editor");
    expect(await status("app/api/drafts/[id]/route.ts", "PATCH", { params: { id: org.draftId }, body: { caption: "Better words" } })).toBe(200);
    expect(await status("app/api/drafts/[id]/reject/route.ts", "POST", { params: { id: org.draftId }, body: { reason: "Not this one" } })).toBe(200);
  });
  it("an editor is refused scheduling a post and rescheduling or cancelling one", async () => {
    await actAs("editor");
    const when = new Date(Date.now() + 86_400_000).toISOString();
    expect(await status("app/api/posts/[id]/schedule/route.ts", "POST", { params: { id: org.draftId }, body: { scheduledFor: when } })).toBe(403);
    expect(await status("app/api/posts/[id]/route.ts", "PATCH", { params: { id: org.postId }, body: { scheduledFor: when } })).toBe(403);
    expect(await status("app/api/posts/[id]/route.ts", "DELETE", { params: { id: org.postId } })).toBe(403);
    await actAs("brand_admin");
    // Allowed through the role check; this post already went out, so it is the state that answers.
    expect(await status("app/api/posts/[id]/route.ts", "PATCH", { params: { id: org.postId }, body: { scheduledFor: when } })).toBe(409);
  });
  it("an editor is refused the chat's Approve and Schedule buttons, a brand admin passes the role check", async () => {
    await actAs("editor");
    expect(await status("app/api/conversations/[id]/approve/route.ts", "POST", { params: { id: org.conversationId } })).toBe(403);
    expect(await status("app/api/conversations/[id]/schedule/route.ts", "POST", { params: { id: org.conversationId }, body: { when: "tonight" } })).toBe(403);
    expect(await status("app/api/conversations/[id]/schedule/route.ts", "DELETE", { params: { id: org.conversationId } })).toBe(403);
    await actAs("brand_admin");
    expect(await status("app/api/conversations/[id]/approve/route.ts", "POST", { params: { id: org.conversationId } })).toBe(409);
  });
  it("a typed \"yes\" approves only for a brand admin", async () => {
    const say = () => callRoute("app/api/conversations/[id]/messages/route.ts", "POST", { params: { id: org.conversationId }, body: { body: "yes" } }).then((r) => r.json() as Promise<{ reply: string | null }>);
    await actAs("editor");
    expect((await say()).reply).toBe(CANNOT_APPROVE);
    await actAs("brand_admin");
    expect((await say()).reply).toBe(NOTHING_TO_APPROVE);
  });
  it("an editor is refused the final approval of a cut", async () => {
    await actAs("editor");
    const cut = { ref: await seedReelCut(db, org, "Org", "final_review"), caption: "Words", when: new Date(Date.now() + 86_400_000).toISOString() };
    expect(await status("app/api/reels/schedule/route.ts", "POST", { body: cut })).toBe(403);
    expect(await status("app/api/reels/schedule/route.ts", "PATCH", { body: { ref: cut.ref, caption: "Words" } })).toBe(403);
  });
});

describe("Viewer: look and download, not change", () => {
  it("a viewer downloads an asset's file", async () => {
    await actAs("viewer");
    const res = await callRoute("app/api/media/[mediaId]/route.ts", "GET", { params: { mediaId: org.mediaId }, query: { download: "1" } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("response-content-disposition");
  });
  it("a viewer browses the library and opens an asset", async () => {
    await actAs("viewer");
    expect(await status("app/api/assets/route.ts", "GET", { query: { brandId: org.brandId } })).toBe(200);
    expect(await status("app/api/assets/[id]/route.ts", "GET", { params: { id: org.assetId } })).toBe(200);
  });
  it("a viewer is refused editing an asset, an editor may", async () => {
    await actAs("viewer");
    expect(await status("app/api/assets/[id]/route.ts", "PATCH", { params: { id: org.assetId }, body: { label: "Changed" } })).toBe(403);
    await actAs("editor");
    expect(await status("app/api/assets/[id]/route.ts", "PATCH", { params: { id: org.assetId }, body: { label: "Changed" } })).toBe(200);
  });
  it("a viewer reads a chat but cannot post in it", async () => {
    await actAs("viewer");
    expect(await status("app/api/conversations/[id]/route.ts", "GET", { params: { id: org.conversationId } })).toBe(200);
    expect(await status("app/api/conversations/[id]/messages/route.ts", "POST", { params: { id: org.conversationId }, body: { body: "Make it shorter" } })).toBe(403);
  });
});
