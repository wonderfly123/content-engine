/** Support > Spend: the figures for a month, and typing in what an entered service cost. Support only. */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@/lib/auth/access";
import { callRoute } from "@/app/api/__tests__/separation/call";
import * as schema from "@/lib/db/schema";
import { seedWorkspace, tableNames, type TestDb } from "@/app/api/__tests__/separation/world";
import type { SpendView } from "../route";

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
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));

const ROUTE = "app/api/support/spend/route.ts";
const support: Access = { userId: "00000000-0000-4000-8000-0000000000a1", email: "s@example.test", role: "support", status: "active", flags: [] };

let db: TestDb;
let orgAdmin: Access;
let workspaceId: string;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  const org = await seedWorkspace(db, "Acme", "00000000-0000-4000-8000-0000000000b1");
  orgAdmin = org.user;
  workspaceId = org.workspaceId;
  state.current = support;
});

const call = async (method: string, request: { query?: Record<string, string>; body?: unknown } = {}) => {
  const res = await callRoute(ROUTE, method, request);
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Partial<SpendView> & { error?: string } };
};

describe("GET /api/support/spend", () => {
  it("refuses an organization admin, a signed-out caller and a disabled Support account", async () => {
    state.current = orgAdmin;
    expect((await call("GET")).status).toBe(403);
    state.current = null;
    expect((await call("GET")).status).toBe(401);
    state.current = { ...support, status: "disabled" };
    expect((await call("GET")).status).toBe(403);
  });

  it("answers Support with both tables for the asked month, and this month by default", async () => {
    await db.insert(schema.platformKeyUsage).values({ workspaceId, purpose: "asset_tagging", model: "claude-haiku-4-5", costUsd: "1.500000", createdAt: new Date("2026-12-03T00:00:00Z") });
    const { status, body } = await call("GET", { query: { month: "2026-12" } });
    expect(status).toBe(200);
    expect(body.month).toBe("2026-12");
    expect(body.organizations?.rows[0]).toMatchObject({ name: "Acme workspace", aiUsd: 1.5 });
    expect(body.services?.rows.map((r) => r.service)).toHaveLength(8);
    expect(body.r2UsdPerGbMonth).toBe(0.015);
    const now = await call("GET");
    expect(now.body.month).toMatch(/^\d{4}-\d{2}$/);
  });

  it("refuses a malformed month", async () => {
    for (const month of ["2026-13", "december", "2026-1"]) expect((await call("GET", { query: { month } })).status).toBe(400);
  });
});

describe("PUT /api/support/spend", () => {
  const put = (body: unknown) => call("PUT", { body });

  it("refuses everyone but Nekter Support and writes nothing", async () => {
    state.current = orgAdmin;
    expect((await put({ month: "2026-12", service: "Vercel", amountUsd: 20 })).status).toBe(403);
    state.current = null;
    expect((await put({ month: "2026-12", service: "Vercel", amountUsd: 20 })).status).toBe(401);
    expect(await db.select().from(schema.serviceCosts)).toHaveLength(0);
  });

  it("saves an entered service with its note and returns the new figures", async () => {
    const { status, body } = await put({ month: "2026-12", service: "Supabase", amountUsd: 25, note: "Pro plan" });
    expect(status).toBe(200);
    expect(body.services?.rows.find((r) => r.service === "Supabase")).toMatchObject({ source: "entered", amountUsd: 25, note: "Pro plan" });
    expect(body.services?.totalUsd).toBe(25);
  });

  it("refuses a measured service, an unknown one, a bad month and a bad amount", async () => {
    for (const bad of [
      { month: "2026-12", service: "Cloudflare R2", amountUsd: 5 },
      { month: "2026-12", service: "Anthropic (shared key)", amountUsd: 5 },
      { month: "2026-12", service: "Stripe", amountUsd: 5 },
      { month: "2026-13", service: "Vercel", amountUsd: 5 },
      { month: "2026-12", service: "Vercel", amountUsd: -1 },
      { month: "2026-12", service: "Vercel", amountUsd: "20" },
      {},
    ]) {
      expect((await put(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(await db.select().from(schema.serviceCosts)).toHaveLength(0);
  });
});
