/**
 * Deleting a disabled person: the refusals, an empty workspace they alone owned going away, a workspace
 * with brands (or other people) refusing before anything changes, memberships and invitations cleaned
 * up, and a retry after the account delete failed finishing the job. Supabase stands in as a map.
 */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tableNames, seedWorkspace, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});

vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null, requireSupport: async () => null }));

import { deletePerson, deleteSchema, DISABLE_FIRST, DELETE_SELF, type DeleteAdmin } from "../delete-person";

const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const GONE = "00000000-0000-4000-8000-0000000000b1";
const HOST = "00000000-0000-4000-8000-0000000000c1";
const OTHER = "00000000-0000-4000-8000-0000000000d1";

let db: TestDb;
let accounts: Map<string, { id: string; email: string; app_metadata: Record<string, unknown>; user_metadata: Record<string, unknown> }>;
let failDelete = false;
let deleteCalls = 0;

const admin: DeleteAdmin = {
  getUser: async (id) => accounts.get(id) ?? null,
  deleteUser: async (id) => {
    deleteCalls++;
    if (failDelete) throw new Error("supabase down");
    accounts.delete(id);
  },
};
const req = (id = GONE) => ({ id, action: "delete" as const });
const rows = async (query: ReturnType<typeof sql>) => (await db.execute(query)).rows as Array<Record<string, unknown>>;
const count = async (table: string) => Number((await rows(sql.raw(`select count(*)::int as n from ${table}`)))[0].n);

/** An empty workspace (no brands) with this person as its only owner. */
async function ownEmptyWorkspace(userId: string, name = "Gone's workspace") {
  const [ws] = await db.insert(schema.workspaces).values({ name }).returning();
  await db.insert(schema.workspaceMembers).values({ workspaceId: ws.id, userId, role: "owner" });
  await db.insert(schema.workspaceCredentials).values({ workspaceId: ws.id, provider: "anthropic", secret: "k" });
  return ws.id;
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  accounts = new Map([
    [GONE, { id: GONE, email: "gone@example.test", app_metadata: { ce_role: "user", ce_status: "disabled" }, user_metadata: { full_name: "Gail Gone" } }],
    [HOST, { id: HOST, email: "host@example.test", app_metadata: { ce_role: "user", ce_status: "active" }, user_metadata: {} }],
  ]);
  failDelete = false;
  deleteCalls = 0;
});

describe("refusals", () => {
  it("only accepts a well formed request", () => {
    expect(deleteSchema.safeParse({ id: "nope", action: "delete" }).success).toBe(false);
    expect(deleteSchema.safeParse({ id: GONE, action: "disable" }).success).toBe(false);
  });
  it("will not delete yourself", async () => {
    await expect(deletePerson(req(GONE), GONE, admin)).rejects.toMatchObject({ status: 400, message: DELETE_SELF });
    expect(accounts.has(GONE)).toBe(true);
  });
  it("will not delete someone who is not disabled, and changes nothing", async () => {
    await ownEmptyWorkspace(HOST, "Host workspace");
    await expect(deletePerson(req(HOST), ADMIN, admin)).rejects.toMatchObject({ status: 400, message: DISABLE_FIRST });
    expect(accounts.has(HOST)).toBe(true);
    expect(await count("workspaces")).toBe(1);
  });
});

describe("their own workspace", () => {
  it("deletes an empty one (with its members, invitations and keys) and then the account", async () => {
    const wsId = await ownEmptyWorkspace(GONE);
    await db.insert(schema.workspaceInvites).values({ workspaceId: wsId, email: "x@example.test", invitedBy: GONE });
    await deletePerson(req(), ADMIN, admin);
    expect(await count("workspaces")).toBe(0);
    expect(await count("workspace_members")).toBe(0);
    expect(await count("workspace_invites")).toBe(0);
    expect(await count("workspace_credentials")).toBe(0);
    expect(accounts.has(GONE)).toBe(false);
  });

  it("refuses when it has brands, naming up to three, and changes nothing", async () => {
    const wsId = await ownEmptyWorkspace(GONE);
    for (const n of ["Alpha", "Beta", "Gamma", "Delta"]) await db.insert(schema.brands).values({ workspaceId: wsId, name: n, slug: n.toLowerCase(), status: "active" });
    await expect(deletePerson(req(), ADMIN, admin)).rejects.toMatchObject({
      status: 409,
      message: "Gail Gone's organization still has brands (Alpha, Beta, Gamma and 1 more). Remove the brands or keep this account disabled.",
    });
    expect(await count("workspaces")).toBe(1);
    expect(await count("workspace_members")).toBe(1);
    expect(accounts.has(GONE)).toBe(true);
    expect(deleteCalls).toBe(0);
  });

  it("changes nothing in other workspaces when a later one refuses", async () => {
    const host = await seedWorkspace(db, "Host", HOST);
    await db.insert(schema.workspaceMembers).values({ workspaceId: host.workspaceId, userId: GONE, role: "staff", brandIds: null });
    const wsId = await ownEmptyWorkspace(GONE);
    await db.insert(schema.brands).values({ workspaceId: wsId, name: "Mine", slug: "mine", status: "active" });
    await expect(deletePerson(req(), ADMIN, admin)).rejects.toMatchObject({ status: 409 });
    expect(await rows(sql`select 1 from workspace_members where user_id = ${GONE}`)).toHaveLength(2);
  });

  it("refuses when it has uploads", async () => {
    const wsId = await ownEmptyWorkspace(GONE);
    await db.insert(schema.mediaObjects).values({ workspaceId: wsId, kind: "raw", r2Key: "k", filename: "a.mp4", contentType: "video/mp4", sizeBytes: 1, uploadedBy: GONE });
    await expect(deletePerson(req(), ADMIN, admin)).rejects.toMatchObject({ status: 409 });
    expect(await count("workspaces")).toBe(1);
  });

  it("refuses when they are the only owner and other people work there", async () => {
    const wsId = await ownEmptyWorkspace(GONE);
    await db.insert(schema.workspaceMembers).values({ workspaceId: wsId, userId: OTHER, role: "staff", brandIds: null });
    await expect(deletePerson(req(), ADMIN, admin)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("only organization admin") });
    expect(await count("workspace_members")).toBe(2);
  });

  it("just leaves a workspace that has another owner", async () => {
    const wsId = await ownEmptyWorkspace(GONE);
    await db.insert(schema.workspaceMembers).values({ workspaceId: wsId, userId: OTHER, role: "owner" });
    await deletePerson(req(), ADMIN, admin);
    expect(await rows(sql`select user_id from workspace_members`)).toEqual([{ user_id: OTHER }]);
    expect(await count("workspaces")).toBe(1);
  });
});

describe("everywhere else", () => {
  it("removes memberships, phone links and the texting number, and keeps the content they made", async () => {
    const host = await seedWorkspace(db, "Host", HOST);
    await db.insert(schema.workspaceMembers).values({ workspaceId: host.workspaceId, userId: GONE, role: "staff", brandIds: null });
    await db.insert(schema.memberPhones).values({ userId: GONE, phoneE164: "+15555550100" });
    await db.insert(schema.memberPhoneBrands).values({ userId: GONE, brandId: host.brandId });
    await db.insert(schema.mediaObjects).values({ workspaceId: host.workspaceId, kind: "raw", r2Key: "k2", filename: "a.mp4", contentType: "video/mp4", sizeBytes: 1, uploadedBy: GONE });
    await deletePerson(req(), ADMIN, admin);
    expect(await rows(sql`select 1 from workspace_members where user_id = ${GONE}`)).toHaveLength(0);
    expect(await rows(sql`select 1 from member_phones where user_id = ${GONE}`)).toHaveLength(0);
    expect(await rows(sql`select 1 from member_phone_brands where user_id = ${GONE}`)).toHaveLength(0);
    expect(await rows(sql`select uploaded_by from media_objects where r2_key = 'k2'`)).toEqual([{ uploaded_by: GONE }]);
    expect(await rows(sql`select 1 from workspace_members where user_id = ${HOST}`)).toHaveLength(1);
    expect(accounts.has(GONE)).toBe(false);
  });

  it("revokes open invitations they sent, and leaves accepted and other people's alone", async () => {
    const host = await seedWorkspace(db, "Host", HOST);
    const inv = (email: string, by: string, extra: object = {}) => ({ workspaceId: host.workspaceId, email, invitedBy: by, ...extra });
    await db.insert(schema.workspaceInvites).values([
      inv("open@example.test", GONE),
      inv("done@example.test", GONE, { acceptedAt: new Date(), acceptedBy: OTHER }),
      inv("hosts@example.test", HOST),
    ]);
    await deletePerson(req(), ADMIN, admin);
    const got = await rows(sql`select email, revoked_at is not null as revoked from workspace_invites order by email`);
    expect(got).toEqual([
      { email: "done@example.test", revoked: false },
      { email: "hosts@example.test", revoked: false },
      { email: "open@example.test", revoked: true },
    ]);
  });
});

describe("retry", () => {
  it("finishes after the account delete failed, without erroring on what is already gone", async () => {
    await ownEmptyWorkspace(GONE);
    failDelete = true;
    await expect(deletePerson(req(), ADMIN, admin)).rejects.toThrow("supabase down");
    expect(await count("workspaces")).toBe(0);
    expect(accounts.has(GONE)).toBe(true);
    failDelete = false;
    await deletePerson(req(), ADMIN, admin);
    expect(accounts.has(GONE)).toBe(false);
  });
  it("treats an account that is already gone as done", async () => {
    accounts.delete(GONE);
    await deletePerson(req(), ADMIN, admin);
    expect(deleteCalls).toBe(0);
  });
});
