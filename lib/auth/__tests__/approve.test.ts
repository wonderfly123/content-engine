/**
 * Approving someone who signed up: role, and placement into an existing workspace (all brands or a
 * chosen few) or a workspace of their own. Placement first, status last; safe to repeat; and never
 * active without a workspace. Supabase stands in as a map of user id -> app_metadata.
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

import { approveSchema, approveUser, type ApproveAdmin } from "../approve";

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const NEWBIE = "00000000-0000-4000-8000-0000000000b1";
const OTHER_BRAND_OWNER = "00000000-0000-4000-8000-0000000000c1";

let db: TestDb;
let store: Record<string, Record<string, unknown>>;
let writes: Array<{ userId: string; meta: Record<string, unknown> }>;
let failWrite = false;

const admin: ApproveAdmin = {
  getUser: async (id) => ({ id, email: "sam@example.test", user_metadata: { full_name: "Sam Lee" }, app_metadata: { ...(store[id] ?? {}) } }),
  setAppMetadata: async (userId, meta) => {
    if (failWrite) throw new Error("supabase down");
    writes.push({ userId, meta });
    store[userId] = meta;
  },
};

const rows = async (query: ReturnType<typeof sql>) => (await db.execute(query)).rows as Array<Record<string, unknown>>;
const memberships = (userId: string) => rows(sql`select workspace_id, role, brand_ids from workspace_members where user_id = ${userId}`);

let owner: Awaited<ReturnType<typeof seedWorkspace>>;
let secondBrandId: string;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  owner = await seedWorkspace(db, "Owner", OWNER);
  const [second] = await db.insert(schema.brands).values({ workspaceId: owner.workspaceId, name: "Second", slug: "second", status: "active" }).returning();
  secondBrandId = second.id;
  store = { [NEWBIE]: { ce_role: "user", ce_status: "waiting", ce_waiting_since: "2026-12-02T00:00:00.000Z" } };
  writes = [];
  failWrite = false;
});

const toWorkspace = (brandIds: string[] | null) => ({ id: NEWBIE, action: "approve" as const, role: "user" as const, placement: { kind: "workspace" as const, workspaceId: owner.workspaceId, brandIds } });

describe("approving into an existing workspace", () => {
  it("adds them as staff with every brand, and makes them an active user", async () => {
    expect(await approveUser(toWorkspace(null), admin)).toEqual({ changed: true });
    expect(await memberships(NEWBIE)).toEqual([{ workspace_id: owner.workspaceId, role: "editor", brand_ids: null }]);
    expect(store[NEWBIE]).toMatchObject({ ce_role: "user", ce_status: "active" });
    expect(store[NEWBIE]).not.toHaveProperty("ce_waiting_since");
    expect(await rows(sql`select 1 from workspaces`)).toHaveLength(1);
  });

  it("limits staff to the brands chosen, and can make the person an admin", async () => {
    await approveUser({ ...toWorkspace([secondBrandId]), role: "support" }, admin);
    expect(await memberships(NEWBIE)).toEqual([{ workspace_id: owner.workspaceId, role: "editor", brand_ids: [secondBrandId] }]);
    expect(store[NEWBIE]).toMatchObject({ ce_role: "support", ce_status: "active" });
  });

  it("refuses a brand that belongs to another workspace, leaving the person waiting and unplaced", async () => {
    const other = await seedWorkspace(db, "Other", OTHER_BRAND_OWNER);
    await expect(approveUser(toWorkspace([other.brandId]), admin)).rejects.toMatchObject({ status: 404 });
    expect(await memberships(NEWBIE)).toEqual([]);
    expect(writes).toEqual([]);
    expect(store[NEWBIE]).toMatchObject({ ce_status: "waiting" });
  });

  it("refuses a workspace that does not exist or is disabled", async () => {
    await expect(approveUser({ ...toWorkspace(null), placement: { kind: "workspace", workspaceId: "00000000-0000-4000-8000-0000000000ff", brandIds: null } }, admin)).rejects.toMatchObject({ status: 404 });
    await db.execute(sql`update workspaces set status = 'disabled'`);
    await expect(approveUser(toWorkspace(null), admin)).rejects.toMatchObject({ status: 400 });
    expect(await memberships(NEWBIE)).toEqual([]);
  });
});

describe("approving into their own workspace", () => {
  it("creates a workspace with them as owner", async () => {
    await approveUser({ id: NEWBIE, action: "approve", role: "user", placement: { kind: "own" } }, admin);
    const mine = await rows(sql`select w.name, m.role, m.brand_ids from workspace_members m join workspaces w on w.id = m.workspace_id where m.user_id = ${NEWBIE}`);
    expect(mine).toEqual([{ name: "Sam's organization", role: "organization_admin", brand_ids: null }]);
    expect(store[NEWBIE]).toMatchObject({ ce_status: "active" });
  });
});

describe("retries", () => {
  it("never leaves someone active without a workspace: when the status write fails they stay waiting, and pressing Approve again finishes it without a second membership", async () => {
    failWrite = true;
    await expect(approveUser(toWorkspace([secondBrandId]), admin)).rejects.toThrow("supabase down");
    expect(store[NEWBIE]).toMatchObject({ ce_status: "waiting" });
    // The placement went first, so a person is never active without one.
    expect(await memberships(NEWBIE)).toHaveLength(1);
    failWrite = false;
    await approveUser(toWorkspace([secondBrandId]), admin);
    expect(await memberships(NEWBIE)).toHaveLength(1);
    expect(store[NEWBIE]).toMatchObject({ ce_status: "active" });
  });

  it("approving twice makes one membership (workspace) or one workspace (own)", async () => {
    await approveUser(toWorkspace(null), admin);
    expect(await approveUser(toWorkspace(null), admin)).toEqual({ changed: false });
    expect(await memberships(NEWBIE)).toHaveLength(1);

    store[NEWBIE] = { ce_role: "user", ce_status: "waiting" };
    await db.execute(sql`delete from workspace_members where user_id = ${NEWBIE}`);
    failWrite = true;
    await expect(approveUser({ id: NEWBIE, action: "approve", role: "user", placement: { kind: "own" } }, admin)).rejects.toThrow();
    failWrite = false;
    await approveUser({ id: NEWBIE, action: "approve", role: "user", placement: { kind: "own" } }, admin);
    expect(await memberships(NEWBIE)).toHaveLength(1);
    expect(await rows(sql`select 1 from workspaces`)).toHaveLength(2); // the seeded one and exactly one for them
  });

  it("leaves someone who is already active exactly as they are", async () => {
    store[NEWBIE] = { ce_role: "support", ce_status: "active" };
    expect(await approveUser(toWorkspace(null), admin)).toEqual({ changed: false });
    expect(writes).toEqual([]);
    expect(await memberships(NEWBIE)).toEqual([]);
  });

  it("re-enabling a declined person who is already in a workspace does not add another", async () => {
    await approveUser(toWorkspace(null), admin);
    store[NEWBIE] = { ...store[NEWBIE], ce_status: "disabled" };
    await approveUser(toWorkspace(null), admin);
    expect(await memberships(NEWBIE)).toHaveLength(1);
    expect(store[NEWBIE]).toMatchObject({ ce_status: "active" });
  });
});

describe("the request shape", () => {
  const id = NEWBIE;
  it("accepts a workspace placement with all brands (null) or a list, and an own placement", () => {
    expect(approveSchema.safeParse({ id, action: "approve", role: "user", placement: { kind: "workspace", workspaceId: owner?.workspaceId ?? id, brandIds: null } }).success).toBe(true);
    expect(approveSchema.safeParse({ id, action: "approve", role: "support", placement: { kind: "workspace", workspaceId: id, brandIds: [id] } }).success).toBe(true);
    expect(approveSchema.safeParse({ id, action: "approve", role: "user", placement: { kind: "own" } }).success).toBe(true);
  });
  it("rejects a missing role or placement, an unknown role, an empty brand list, and non-uuids", () => {
    expect(approveSchema.safeParse({ id, action: "approve" }).success).toBe(false);
    expect(approveSchema.safeParse({ id, action: "approve", role: "user" }).success).toBe(false);
    expect(approveSchema.safeParse({ id, action: "approve", role: "owner", placement: { kind: "own" } }).success).toBe(false);
    expect(approveSchema.safeParse({ id, action: "approve", role: "user", placement: { kind: "workspace", workspaceId: id, brandIds: [] } }).success).toBe(false);
    expect(approveSchema.safeParse({ id, action: "approve", role: "user", placement: { kind: "workspace", workspaceId: "x", brandIds: null } }).success).toBe(false);
    expect(approveSchema.safeParse({ id: "nope", action: "approve", role: "user", placement: { kind: "own" } }).success).toBe(false);
  });
});
