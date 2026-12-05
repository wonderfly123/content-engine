import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type TestDb } from "@/app/api/__tests__/separation/world";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});

vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));

import * as schema from "@/lib/db/schema";
import { ensureWorkspace, provisionUser, type UserAdmin } from "../provision";

let db: TestDb;
const USER = "00000000-0000-4000-8000-0000000000aa";
const count = async (table: string) => Number(((await db.execute(sql.raw(`select count(*)::int as n from ${table}`))).rows[0] as { n: number }).n);

function fakeAdmin(existingAdmins: number, stored: Record<string, Record<string, unknown>> = {}) {
  const writes: Array<{ userId: string; meta: Record<string, unknown> }> = [];
  const admin: UserAdmin = {
    countActiveSupport: async () => existingAdmins,
    getAppMetadata: async (userId) => ({ ...(stored[userId] ?? {}) }),
    setAppMetadata: async (userId, meta) => {
      writes.push({ userId, meta });
      stored[userId] = meta;
    },
  };
  return { admin, writes };
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
});

const members = async () => (await db.execute(sql`select user_id from workspace_members`)).rows;

describe("first sign-in", () => {
  it("makes a new person active at once: user role, their own workspace as owner, and onboarding next", async () => {
    const { admin, writes } = fakeAdmin(1);
    const result = await provisionUser({ id: USER, email: "sam@example.test" }, admin);
    expect(result).toEqual({ refreshSession: true, isNew: true, invited: false });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toEqual({ userId: USER, meta: { ce_role: "user", ce_status: "active" } });
    expect(await count("workspaces")).toBe(1);
    expect((await db.execute(sql`select role from workspace_members where user_id = ${USER}`)).rows).toEqual([{ role: "organization_admin" }]);
  });

  it("names the new organization after their first name, and makes them its organization admin", async () => {
    const { admin } = fakeAdmin(1);
    await provisionUser({ id: USER, email: "sam@example.test", user_metadata: { full_name: "sam rivera" } }, admin);
    expect((await db.execute(sql`select name from workspaces`)).rows).toEqual([{ name: "Sam's organization" }]);
    expect((await db.execute(sql`select role from workspace_members where user_id = ${USER}`)).rows).toEqual([{ role: "organization_admin" }]);
  });

  it("falls back to the email's first part, then to My organization", async () => {
    const { admin } = fakeAdmin(1);
    await provisionUser({ id: USER, email: "jo@example.test" }, admin);
    await provisionUser({ id: "00000000-0000-4000-8000-0000000000dd", email: null }, admin);
    expect((await db.execute(sql`select name from workspaces order by name`)).rows).toEqual([{ name: "Jo's organization" }, { name: "My organization" }]);
  });

  it("does not write again when the same person signs in once more", async () => {
    const { admin, writes } = fakeAdmin(1);
    await provisionUser({ id: USER, email: "sam@example.test" }, admin);
    const again = await provisionUser({ id: USER, email: "sam@example.test", app_metadata: { ce_role: "user", ce_status: "active" } }, admin);
    expect(again).toEqual({ refreshSession: false, isNew: false, invited: false });
    expect(writes).toHaveLength(1);
    expect(await count("workspaces")).toBe(1);
  });

  it("sets a person up only once when two sign-ins land at once, even with a stale token copy", async () => {
    const { admin, writes } = fakeAdmin(1);
    const user = { id: USER, email: "sam@example.test" };
    const results = await Promise.all([provisionUser(user, admin), provisionUser(user, admin), provisionUser(user, admin)]);
    expect(writes).toHaveLength(1);
    expect(results.filter((r) => r.isNew)).toHaveLength(1);
    expect(await count("workspaces")).toBe(1);
  });

  it("lets in an account still marked waiting as a new sign-up: active, its role kept, the waiting marks cleared, a workspace of its own", async () => {
    const stored = { [USER]: { ce_role: "user", ce_status: "waiting", ce_waiting_since: "2026-12-02T00:00:00Z", ce_admins_emailed_at: "2026-12-02T00:00:01Z", provider: "google" } };
    const { admin, writes } = fakeAdmin(1, stored);
    const result = await provisionUser({ id: USER, email: "sam@example.test", app_metadata: stored[USER] }, admin);
    expect(result).toEqual({ refreshSession: true, isNew: true, invited: false });
    expect(writes[0].meta).toEqual({ ce_role: "user", ce_status: "active", provider: "google" });
    expect(await count("workspaces")).toBe(1);
  });

  it("lets a waiting account in through its invite instead, with no workspace of its own", async () => {
    const owner = await seedWorkspace(db, "Owner", "00000000-0000-4000-8000-0000000000cc");
    await db.insert(schema.workspaceInvites).values({ workspaceId: owner.workspaceId, email: "sam@example.test", brandIds: [owner.brandId], invitedBy: owner.user.userId });
    const stored = { [USER]: { ce_role: "user", ce_status: "waiting" } };
    const { admin } = fakeAdmin(1, stored);
    const result = await provisionUser({ id: USER, email: "Sam@Example.test", email_confirmed_at: "2026-12-02T00:00:00Z", app_metadata: stored[USER] }, admin);
    expect(result).toEqual({ refreshSession: true, isNew: false, invited: true });
    expect(await count("workspaces")).toBe(1);
    expect((await db.execute(sql`select role, brand_ids from workspace_members where user_id = ${USER}`)).rows).toEqual([{ role: "editor", brand_ids: [owner.brandId] }]);
  });

  it("makes the very first account the platform admin, active, with a workspace", async () => {
    const { admin, writes } = fakeAdmin(0);
    const result = await provisionUser({ id: USER, email: "first@example.test" }, admin);
    expect(writes[0].meta).toEqual({ ce_role: "support", ce_status: "active" });
    expect(result).toEqual({ refreshSession: true, isNew: true, invited: false });
    expect(await count("workspaces")).toBe(1);
  });

  it("leaves an already-active user with a workspace exactly as they are", async () => {
    const { admin, writes } = fakeAdmin(1);
    const active = { id: USER, email: "sam@example.test", app_metadata: { ce_role: "user", ce_status: "active" } };
    // Their own workspace, made earlier.
    await ensureWorkspace(active);
    const before = (await db.execute(sql`select workspace_id, role from workspace_members where user_id = ${USER}`)).rows;
    const again = await provisionUser(active, admin);
    expect(again).toEqual({ refreshSession: false, isNew: false, invited: false });
    expect(writes).toEqual([]);
    expect(await count("workspaces")).toBe(1);
    expect((await db.execute(sql`select workspace_id, role from workspace_members where user_id = ${USER}`)).rows).toEqual(before);
  });

  it("keeps an account from before approval existed (no status, already in a workspace) active", async () => {
    const { admin, writes } = fakeAdmin(1);
    await ensureWorkspace({ id: USER, email: "old@example.test" });
    const result = await provisionUser({ id: USER, email: "old@example.test" }, admin);
    expect(writes[0].meta).toMatchObject({ ce_role: "user", ce_status: "active" });
    expect(result).toMatchObject({ isNew: false, invited: false });
    expect(await count("workspaces")).toBe(1);
  });

  it("still gives an active user who somehow has no workspace one of their own", async () => {
    const { admin } = fakeAdmin(1);
    const result = await provisionUser({ id: USER, email: "sam@example.test", app_metadata: { ce_role: "user", ce_status: "active" } }, admin);
    expect(result.isNew).toBe(true);
    expect(await count("workspaces")).toBe(1);
  });

  it("treats an unrecognised stored status as no status, instead of looping the person through set-up", async () => {
    const { admin, writes } = fakeAdmin(1);
    await provisionUser({ id: USER, email: "sam@example.test", app_metadata: { ce_status: "vip" } }, admin);
    expect(writes[0].meta).toMatchObject({ ce_status: "active" });
  });

  it("never re-enables a disabled account or changes its role, and gives it no workspace", async () => {
    const { admin, writes } = fakeAdmin(1);
    const result = await provisionUser({ id: USER, email: "sam@example.test", app_metadata: { ce_role: "user", ce_status: "disabled" } }, admin);
    expect(writes).toEqual([]);
    expect(result).toEqual({ refreshSession: false, isNew: false, invited: false });
    expect(await count("workspaces")).toBe(0);
  });

  it("creates only one workspace when two sign-ins land at once", async () => {
    const user = { id: USER, email: "sam@example.test" };
    const created = await Promise.all([ensureWorkspace(user), ensureWorkspace(user), ensureWorkspace(user)]);
    expect(created.filter(Boolean)).toHaveLength(1);
    expect(await count("workspaces")).toBe(1);
    expect(await count("workspace_members")).toBe(1);
  });

  it("keeps separate people in separate workspaces", async () => {
    await ensureWorkspace({ id: USER, email: "sam@example.test" });
    await ensureWorkspace({ id: "00000000-0000-4000-8000-0000000000bb", email: "alex@example.test" });
    expect(await count("workspaces")).toBe(2);
    const shared = (await db.execute(sql`select workspace_id from workspace_members group by workspace_id having count(*) > 1`)).rows;
    expect(shared).toEqual([]);
  });
});
