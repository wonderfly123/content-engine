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

type Body = {
  error?: string;
  requests?: Array<{ email: string; status: string }>;
  emails?: string[];
  counts?: Record<string, number>;
  page?: number;
  pageSize?: number;
  total?: number;
};

async function call(method: string, body?: unknown, query?: Record<string, string>) {
  const res = await callRoute(ROUTE, method, { ...(body === undefined ? {} : { body }), query });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Body };
}
const list = (query: Record<string, string> = {}) => call("GET", undefined, query);
const emailsOf = (body: Body) => body.requests!.map((r) => r.email);
/** `n` more requests with one status, p0 the oldest, all newer than the two seeded ones. */
const seed = (n: number, status: "new" | "approved" | "joined" | "declined" = "new") =>
  db.insert(schema.accessRequests).values(
    Array.from({ length: n }, (_, i) => ({ email: `${status}${i}@example.test`, source: "form" as const, status, createdAt: new Date(Date.UTC(2026, 11, 3, 0, i)) })),
  );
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
  it("pages 25 at a time, newest first, with a count for every status", async () => {
    await seed(28);
    await seed(3, "approved");
    await seed(1, "declined");
    const first = await list();
    expect(first.body).toMatchObject({ page: 1, pageSize: 25, total: 30, counts: { new: 30, approved: 3, joined: 0, declined: 1 } });
    expect(emailsOf(first.body)).toEqual(Array.from({ length: 25 }, (_, i) => `new${27 - i}@example.test`));
    const second = await list({ page: "2" });
    expect(emailsOf(second.body)).toEqual(["new2@example.test", "new1@example.test", "new0@example.test", "newer@example.test", "old@example.test"]);
    expect(second.body).toMatchObject({ page: 2, total: 30 });
    expect((await list({ status: "approved" })).body).toMatchObject({ total: 3, requests: [{ email: "approved2@example.test" }, {}, {}] });
  });
  it("keeps a stable order for requests made at the same moment", async () => {
    const createdAt = new Date("2026-12-05");
    await db.insert(schema.accessRequests).values(Array.from({ length: 40 }, (_, i) => ({ email: `tie${i}@example.test`, source: "form" as const, createdAt })));
    const seen = [...emailsOf((await list()).body), ...emailsOf((await list({ page: "2" })).body)];
    expect(new Set(seen).size).toBe(42);
  });
  it("answers an empty list past the end", async () => {
    const res = await list({ page: "9" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ requests: [], page: 9, total: 2 });
  });
  it("answers 400 to a bad status or page", async () => {
    for (const query of [{ status: "all" } as Record<string, string>, { page: "0" }, { page: "-1" }, { page: "1.5" }, { page: "two" }, { emails: "yes" }]) {
      expect((await list(query)).status).toBe(400);
    }
  });
  it("gives every email with a status, not just one page", async () => {
    await seed(28);
    await seed(2, "approved");
    const res = await list({ status: "new", emails: "1" });
    expect(res.body.emails).toHaveLength(30);
    expect(res.body.emails![0]).toBe("new27@example.test");
    expect((await list({ status: "approved", emails: "1" })).body).toEqual({ emails: ["approved1@example.test", "approved0@example.test"] });
  });
  it("answers a change with the view it was made from", async () => {
    await seed(25);
    const res = await call("PATCH", { id, action: "approve", status: "new", page: 2 });
    expect(res.body).toMatchObject({ page: 2, pageSize: 25, total: 26, counts: { new: 26, approved: 1 } });
    expect(emailsOf(res.body)).toEqual(["newer@example.test"]);
    const undone = await call("PATCH", { id, action: "reopen", status: "approved", page: 1 });
    expect(undone.body).toMatchObject({ requests: [], total: 0, counts: { new: 27, approved: 0 } });
    expect((await call("PATCH", { id, action: "approve", status: "all" })).status).toBe(400);
    expect((await call("PATCH", { id, action: "approve", page: 0 })).status).toBe(400);
  });
  it("is for Nekter Support only", async () => {
    for (const who of [null, { ...me, role: "user" as const }]) {
      state.current = who;
      expect((await call("GET")).status).toBe(403);
      expect((await list({ status: "new", emails: "1" })).status).toBe(403);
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
