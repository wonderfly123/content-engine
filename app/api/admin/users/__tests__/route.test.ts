/**
 * Admin > People: listing puts people who are waiting first; approving carries the role and the
 * placement; declining is disabling; nobody waiting can be made an admin without a workspace.
 * Supabase auth stands in as a map of user id -> user; nothing real is touched or sent.
 */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@/lib/auth/access";
import { callRoute } from "@/app/api/__tests__/separation/call";
import * as schema from "@/lib/db/schema";
import { seedWorkspace, tableNames, type TestDb } from "@/app/api/__tests__/separation/world";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { current: null as unknown, failDelete: false, users: new Map<string, { id: string; email: string; created_at: string; app_metadata: Record<string, unknown>; user_metadata: Record<string, unknown> }>() };
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current, requireAdmin: async () => { if (!state.current) throw new Error("Admins only."); return state.current; } }));
vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: [...state.users.values()] }, error: null }),
        getUserById: async (id: string) => ({ data: { user: state.users.get(id) ?? null }, error: state.users.has(id) ? null : { message: "not found" } }),
        deleteUser: async (id: string) => {
          if (state.failDelete) return { error: { message: "down" } };
          state.users.delete(id);
          return { error: null };
        },
        updateUserById: async (id: string, patch: { app_metadata: Record<string, unknown> }) => {
          state.users.get(id)!.app_metadata = patch.app_metadata;
          return { error: null };
        },
      },
    },
  }),
}));

const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const WAITING = "00000000-0000-4000-8000-0000000000b1";
const ACTIVE = "00000000-0000-4000-8000-0000000000c1";
const ROUTE = "app/api/admin/users/route.ts";
const me: Access = { userId: ADMIN, email: "admin@example.test", role: "admin", status: "active" };

let db: TestDb;
let workspaceId: string;

const add = (id: string, email: string, meta: Record<string, unknown>, created = "2026-12-01T00:00:00Z") =>
  state.users.set(id, { id, email, created_at: created, app_metadata: meta, user_metadata: {} });
async function call(method: string, body?: unknown) {
  const res = await callRoute(ROUTE, method, body === undefined ? {} : { body });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> & { users?: Array<{ id: string; status: string }> } };
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  workspaceId = (await seedWorkspace(db, "Admin", ADMIN)).workspaceId;
  state.current = me;
  state.failDelete = false;
  state.users = new Map();
  add(ADMIN, "admin@example.test", { ce_role: "admin", ce_status: "active" });
  add(ACTIVE, "active@example.test", { ce_role: "user", ce_status: "active" });
  add(WAITING, "waiting@example.test", { ce_role: "user", ce_status: "waiting", ce_waiting_since: "2026-12-02T00:00:00Z" });
});

describe("the list", () => {
  it("shows people waiting first, with the wait time", async () => {
    const res = await call("GET");
    expect(res.body.users!.map((u) => u.status)).toEqual(["waiting", "active", "active"]);
    expect(res.body.users![0]).toMatchObject({ id: WAITING, status: "waiting", waitingSince: "2026-12-02T00:00:00Z" });
  });
  it("refuses anyone who is not an admin", async () => {
    state.current = null;
    expect((await call("GET")).status).toBe(403);
  });
});

describe("approve", () => {
  it("places the person and activates them in one request", async () => {
    const res = await call("PATCH", { id: WAITING, action: "approve", role: "user", placement: { kind: "workspace", workspaceId, brandIds: null } });
    expect(res.status).toBe(200);
    expect(state.users.get(WAITING)!.app_metadata).toMatchObject({ ce_role: "user", ce_status: "active" });
    expect((await db.execute(sql`select role from workspace_members where user_id = ${WAITING}`)).rows).toEqual([{ role: "editor" }]);
    expect(res.body.users!.find((u) => u.id === WAITING)!.status).toBe("active");
  });
  it("gives a new customer their own workspace", async () => {
    expect((await call("PATCH", { id: WAITING, action: "approve", role: "user", placement: { kind: "own" } })).status).toBe(200);
    expect((await db.execute(sql`select role from workspace_members where user_id = ${WAITING}`)).rows).toEqual([{ role: "organization_admin" }]);
  });
  it("answers 400 to an approve without a role or placement, and changes nothing", async () => {
    expect((await call("PATCH", { id: WAITING, action: "approve" })).status).toBe(400);
    expect((await call("PATCH", { id: WAITING, action: "approve", role: "user" })).status).toBe(400);
    expect(state.users.get(WAITING)!.app_metadata).toMatchObject({ ce_status: "waiting" });
  });
  it("answers 404 for a brand of another workspace and leaves the person waiting", async () => {
    const other = await seedWorkspace(db, "Other", "00000000-0000-4000-8000-0000000000d1");
    const res = await call("PATCH", { id: WAITING, action: "approve", role: "user", placement: { kind: "workspace", workspaceId, brandIds: [other.brandId] } });
    expect(res.status).toBe(404);
    expect(state.users.get(WAITING)!.app_metadata).toMatchObject({ ce_status: "waiting" });
  });
  it("answers 403 to a non-admin", async () => {
    state.current = null;
    expect((await call("PATCH", { id: WAITING, action: "approve", role: "user", placement: { kind: "own" } })).status).toBe(403);
  });
});

describe("the other actions", () => {
  it("declining is disabling", async () => {
    expect((await call("PATCH", { id: WAITING, action: "disable" })).status).toBe(200);
    expect(state.users.get(WAITING)!.app_metadata).toMatchObject({ ce_status: "disabled" });
  });
  it("will not make someone waiting an admin (they would be active with no workspace)", async () => {
    expect((await call("PATCH", { id: WAITING, action: "make_admin" })).status).toBe(400);
    expect(state.users.get(WAITING)!.app_metadata).toMatchObject({ ce_role: "user", ce_status: "waiting" });
  });
  it("still makes an active person an admin and back", async () => {
    await call("PATCH", { id: ACTIVE, action: "make_admin" });
    expect(state.users.get(ACTIVE)!.app_metadata).toMatchObject({ ce_role: "admin", ce_status: "active" });
    await call("PATCH", { id: ACTIVE, action: "make_user" });
    expect(state.users.get(ACTIVE)!.app_metadata).toMatchObject({ ce_role: "user", ce_status: "active" });
  });
  it("keeps the self-lockout protections", async () => {
    expect((await call("PATCH", { id: ADMIN, action: "disable" })).status).toBe(400);
    expect((await call("PATCH", { id: ADMIN, action: "make_user" })).status).toBe(400);
  });
});

describe("delete", () => {
  const GONE = "00000000-0000-4000-8000-0000000000e1";
  beforeEach(() => add(GONE, "gone@example.test", { ce_role: "user", ce_status: "disabled" }));

  it("deletes a disabled person, and the list no longer shows them", async () => {
    await db.insert(schema.workspaceMembers).values({ workspaceId, userId: GONE, role: "staff", brandIds: null });
    const res = await call("PATCH", { id: GONE, action: "delete" });
    expect(res.status).toBe(200);
    expect(res.body.users!.some((u) => u.id === GONE)).toBe(false);
    expect(state.users.has(GONE)).toBe(false);
    expect((await db.execute(sql`select 1 from workspace_members where user_id = ${GONE}`)).rows).toHaveLength(0);
  });
  it("refuses someone who is not disabled", async () => {
    const res = await call("PATCH", { id: ACTIVE, action: "delete" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Disable them first.");
    expect(state.users.has(ACTIVE)).toBe(true);
  });
  it("refuses deleting yourself", async () => {
    expect((await call("PATCH", { id: ADMIN, action: "delete" })).status).toBe(400);
    expect(state.users.has(ADMIN)).toBe(true);
  });
  it("answers 409 when their workspace still has brands, and deletes nothing", async () => {
    const [ws] = await db.insert(schema.workspaces).values({ name: "Gone workspace" }).returning();
    await db.insert(schema.workspaceMembers).values({ workspaceId: ws.id, userId: GONE, role: "owner" });
    await db.insert(schema.brands).values({ workspaceId: ws.id, name: "Keepers", slug: "keepers", status: "active" });
    const res = await call("PATCH", { id: GONE, action: "delete" });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("still has brands (Keepers)");
    expect(state.users.has(GONE)).toBe(true);
  });
  it("can be pressed again after the account delete failed", async () => {
    state.failDelete = true;
    expect((await call("PATCH", { id: GONE, action: "delete" })).status).toBe(400);
    expect(state.users.has(GONE)).toBe(true);
    state.failDelete = false;
    expect((await call("PATCH", { id: GONE, action: "delete" })).status).toBe(200);
    expect(state.users.has(GONE)).toBe(false);
  });
  it("answers 403 to a non-admin, before touching anything", async () => {
    state.current = null;
    expect((await call("PATCH", { id: GONE, action: "delete" })).status).toBe(403);
    expect(state.users.has(GONE)).toBe(true);
  });
});
