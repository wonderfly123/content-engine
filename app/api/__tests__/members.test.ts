/**
 * Settings > People: the owner adds a content partner as staff limited to chosen brands, changes
 * their brands, and removes them. Owner only; a workspace always keeps an owner; an owner always
 * sees every brand; adding an email that has never signed in creates nobody and sends nothing.
 */
import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";
import { callRoute } from "./separation/call";
import { seedRestrictedStaff, seedWorkspace, tableNames, type Seeded, type TestDb } from "./separation/world";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { current: null as unknown, users: new Map<string, string>() };
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("./separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current, requireAdmin: async () => state.current }));
// Supabase auth stands in as a map of email -> user id; nothing is ever created or sent.
vi.mock("@/lib/auth/user-lookup", () => ({
  findUserIdByEmail: async (email: string) => state.users.get(email.toLowerCase()) ?? null,
  emailsFor: async (ids: string[]) => new Map([...state.users].filter(([, id]) => ids.includes(id)).map(([email, id]) => [id, email])),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

const OWNER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const PARTNER = "00000000-0000-4000-8000-00000000000c";

let db: TestDb;
let owner: Seeded;
let other: Seeded;
let secondBrandId: string;
const partner: Access = { userId: PARTNER, email: "partner@example.test", role: "user", status: "active" };

const as = (who: Access | null) => {
  state.current = who;
};
const MEMBERS = "app/api/workspace/members/route.ts";
const MEMBER = "app/api/workspace/members/[userId]/route.ts";

async function call(route: string, method: string, request: Parameters<typeof callRoute>[2] = {}) {
  const res = await callRoute(route, method, request);
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

async function membership(userId: string, workspaceId = owner.workspaceId) {
  const [row] = await db
    .select()
    .from(schema.workspaceMembers)
    .where(and(eq(schema.workspaceMembers.userId, userId), eq(schema.workspaceMembers.workspaceId, workspaceId)));
  return row ?? null;
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  owner = await seedWorkspace(db, "Owner", OWNER);
  other = await seedWorkspace(db, "Other", OTHER);
  const [second] = await db.insert(schema.brands).values({ workspaceId: owner.workspaceId, name: "Second brand", slug: "second", status: "active" }).returning();
  secondBrandId = second.id;
  state.users = new Map([
    ["partner@example.test", PARTNER],
    ["owner@example.test", OWNER],
  ]);
});

describe("adding someone", () => {
  it("adds a person who has signed in before, as staff limited to the chosen brands", async () => {
    as(owner.user);
    const res = await call(MEMBERS, "POST", { body: { email: "Partner@Example.test", role: "staff", brandIds: [secondBrandId] } });
    expect(res.status).toBe(201);
    expect(await membership(PARTNER)).toMatchObject({ role: "staff", brandIds: [secondBrandId] });

    // The partner now reaches that brand and nothing else of the workspace.
    as(partner);
    expect((await call("app/api/assets/route.ts", "GET", { query: { brandId: secondBrandId } })).status).toBe(200);
    expect((await call("app/api/assets/route.ts", "GET", { query: { brandId: owner.brandId } })).status).toBe(404);
    const brands = await call("app/api/brands/route.ts", "GET");
    expect((brands.body.brands as Array<{ id: string }>).map((b) => b.id)).toEqual([secondBrandId]);
  });

  it("can give every brand", async () => {
    as(owner.user);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "staff", brandIds: null } })).status).toBe(201);
    expect(await membership(PARTNER)).toMatchObject({ role: "staff", brandIds: null });
  });

  it("an email that has never signed in: nobody is added, and they're asked to sign in once", async () => {
    as(owner.user);
    const res = await call(MEMBERS, "POST", { body: { email: "nobody@example.test", role: "staff", brandIds: [secondBrandId] } });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe("Ask them to sign in once, then add them here.");
    expect(await db.select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.workspaceId, owner.workspaceId))).toHaveLength(1);
  });

  it("refuses: no brand picked, another workspace's brand, someone already in, an owner role", async () => {
    as(owner.user);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "staff", brandIds: [] } })).status).toBe(400);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "staff", brandIds: [other.brandId] } })).status).toBe(404);
    expect((await call(MEMBERS, "POST", { body: { email: "partner@example.test", role: "owner", brandIds: null } })).status).toBe(400);
    expect((await call(MEMBERS, "POST", { body: { email: "owner@example.test", role: "staff", brandIds: null } })).status).toBe(409);
    expect(await membership(PARTNER)).toBeNull();
  });
});

describe("changing and removing", () => {
  beforeEach(async () => {
    await seedRestrictedStaff(db, owner, PARTNER);
  });

  it("lists people with their brands, for the owner only", async () => {
    as(owner.user);
    const res = await call(MEMBERS, "GET");
    expect(res.status).toBe(200);
    const members = res.body.members as Array<{ userId: string; role: string; brandIds: string[] | null; email: string | null; you: boolean }>;
    expect(members.map((m) => [m.userId, m.role, m.you])).toEqual([
      [OWNER, "owner", true],
      [PARTNER, "staff", false],
    ]);
    expect(members[1].brandIds).toHaveLength(1);
    expect(members[1].email).toBe("partner@example.test");
    expect((res.body.brands as Array<{ id: string }>).map((b) => b.id)).not.toContain(other.brandId);

    as(partner);
    expect((await call(MEMBERS, "GET")).status).toBe(403);
  });

  it("staff cannot add, change or remove anyone", async () => {
    as(partner);
    expect((await call(MEMBERS, "POST", { body: { email: "owner@example.test", role: "staff", brandIds: null } })).status).toBe(403);
    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { brandIds: null } })).status).toBe(403);
    expect((await call(MEMBER, "DELETE", { params: { userId: OWNER } })).status).toBe(403);
    expect((await membership(PARTNER))?.brandIds).toHaveLength(1);
  });

  it("changes a member's brands, and their phone stops texting for a brand they lose", async () => {
    const [allowed] = (await membership(PARTNER))!.brandIds!;
    await db.insert(schema.memberPhoneBrands).values({ userId: PARTNER, brandId: allowed });
    as(owner.user);
    const res = await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { brandIds: [secondBrandId] } });
    expect(res.status).toBe(200);
    expect((await membership(PARTNER))?.brandIds).toEqual([secondBrandId]);
    expect(await db.select().from(schema.memberPhoneBrands).where(eq(schema.memberPhoneBrands.userId, PARTNER))).toEqual([]);

    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { brandIds: null } })).status).toBe(200);
    expect((await membership(PARTNER))?.brandIds).toBeNull();
    // Someone outside the workspace, and another workspace's brand: 404.
    expect((await call(MEMBER, "PATCH", { params: { userId: OTHER }, body: { brandIds: null } })).status).toBe(404);
    expect((await call(MEMBER, "PATCH", { params: { userId: PARTNER }, body: { brandIds: [other.brandId] } })).status).toBe(404);
  });

  it("an owner always sees every brand: restricting the owner is refused", async () => {
    as(owner.user);
    const res = await call(MEMBER, "PATCH", { params: { userId: OWNER }, body: { brandIds: [owner.brandId] } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("An owner always sees every brand.");
    expect((await membership(OWNER))?.brandIds).toBeNull();
  });

  it("the last owner cannot be removed, not even by themself", async () => {
    as(owner.user);
    const res = await call(MEMBER, "DELETE", { params: { userId: OWNER } });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("A workspace needs at least one owner.");
    expect(await membership(OWNER)).not.toBeNull();
  });

  it("removes a member: they lose the workspace's brands at once", async () => {
    as(owner.user);
    expect((await call(MEMBER, "DELETE", { params: { userId: PARTNER } })).status).toBe(200);
    expect(await membership(PARTNER)).toBeNull();
    as(partner);
    expect((await call("app/api/brands/route.ts", "GET")).body.brands).toEqual([]);
    // Another workspace's person cannot be removed from here.
    as(owner.user);
    expect((await call(MEMBER, "DELETE", { params: { userId: OTHER } })).status).toBe(404);
    expect(await membership(OTHER, other.workspaceId)).not.toBeNull();
  });
});
