/** Support > Requests: Nekter Support only; approve, decline and reopen; a joined request is locked. */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@/lib/auth/access";
import { callRoute } from "@/app/api/__tests__/separation/call";
import * as schema from "@/lib/db/schema";
import { tableNames, type TestDb } from "@/app/api/__tests__/separation/world";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { current: null as unknown };
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current, requireSupport: async () => { const a = state.current as Access | null; if (!a || a.status !== "active" || a.role !== "support") throw new Error("Nekter Support only."); return a; } }));

const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const ROUTE = "app/api/support/access-requests/route.ts";
const me: Access = { userId: ADMIN, email: "admin@example.test", role: "support", status: "active", flags: [] };

let db: TestDb;
let id: string;

async function call(method: string, body?: unknown) {
  const res = await callRoute(ROUTE, method, body === undefined ? {} : { body });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as { error?: string; requests?: Array<{ email: string; status: string }> } };
}
const row = async () => (await db.select().from(schema.accessRequests).where(sql`id = ${id}`))[0];

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  state.current = me;
  [{ id }] = await db.insert(schema.accessRequests).values({ email: "old@example.test", source: "form", instagram: "brand", reason: "Reels", createdAt: new Date("2026-12-01") }).returning();
  await db.insert(schema.accessRequests).values({ email: "newer@example.test", source: "google", createdAt: new Date("2026-12-02") });
});

describe("access requests", () => {
  it("lists newest first", async () => {
    const res = await call("GET");
    expect(res.body.requests!.map((r) => r.email)).toEqual(["newer@example.test", "old@example.test"]);
    expect(res.body.requests![1]).toMatchObject({ instagram: "brand", reason: "Reels" });
  });
  it("is for Nekter Support only", async () => {
    for (const who of [null, { ...me, role: "user" as const }]) {
      state.current = who;
      expect((await call("GET")).status).toBe(403);
      expect((await call("PATCH", { id, action: "approve" })).status).toBe(403);
    }
    expect((await row()).status).toBe("new");
  });
  it("approves, declines and reopens, recording who decided", async () => {
    expect((await call("PATCH", { id, action: "approve" })).status).toBe(200);
    expect(await row()).toMatchObject({ status: "approved", decidedBy: ADMIN });
    expect((await row()).decidedAt).not.toBeNull();
    await call("PATCH", { id, action: "decline" });
    expect((await row()).status).toBe("declined");
    await call("PATCH", { id, action: "reopen" });
    expect(await row()).toMatchObject({ status: "new", decidedAt: null, decidedBy: null });
  });
  it("will not change a joined request", async () => {
    await db.update(schema.accessRequests).set({ status: "joined" });
    for (const action of ["approve", "decline", "reopen"]) expect((await call("PATCH", { id, action })).status).toBe(409);
    expect((await row()).status).toBe("joined");
  });
  it("answers 400 to a bad request and 404 to an unknown id", async () => {
    expect((await call("PATCH", { id, action: "delete" })).status).toBe(400);
    expect((await call("PATCH", { id: "00000000-0000-4000-8000-0000000000ff", action: "approve" })).status).toBe(404);
  });
});
