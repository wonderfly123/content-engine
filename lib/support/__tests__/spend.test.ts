import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});

import * as schema from "@/lib/db/schema";
import { workspaceStorageBytes } from "@/lib/limits/storage";
import {
  currentMonth,
  monthRange,
  organizationSpend,
  parseMonth,
  R2_USD_PER_GB_MONTH,
  roundCents,
  saveServiceCost,
  SERVICES,
  serviceSpend,
} from "../spend";

let db: TestDb;
let alpha: Seeded;
let beta: Seeded;
const GIB = 1024 ** 3;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  alpha = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-0000000000a1");
  beta = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-0000000000b1");
});

const ai = (workspaceId: string, usd: string, createdAt: string) =>
  db.insert(schema.platformKeyUsage).values({ workspaceId, purpose: "asset_tagging", model: "claude-haiku-4-5", costUsd: usd, createdAt: new Date(createdAt) });
const bigClip = (s: Seeded, bytes: number) =>
  db.insert(schema.mediaObjects).values({
    workspaceId: s.workspaceId,
    brandId: s.brandId,
    kind: "raw",
    r2Key: `ws/${s.workspaceId}/big-${bytes}.mov`,
    filename: "big.mov",
    contentType: "video/quicktime",
    sizeBytes: bytes,
    status: "ready",
    uploadedBy: s.user.userId,
  });
const editorJob = (s: Seeded, costUsd: string | null, createdAt: string) =>
  db.insert(schema.editorJobs).values({ workspaceId: s.workspaceId, conversationId: s.conversationId, kind: "first_cut", status: "done", model: "m", costUsd, createdAt: new Date(createdAt) });

describe("months", () => {
  it("accepts only YYYY-MM and gives UTC month boundaries", () => {
    expect(parseMonth("2026-12")).toBe("2026-12");
    for (const bad of ["2026-13", "2026-00", "2026-1", "26-12", "2026-12-01", "", "december"]) expect(parseMonth(bad)).toBeNull();
    const r = monthRange("2026-12");
    expect(r.start.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(r.end.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(r.firstDay).toBe("2026-12-01");
  });

  it("names the current month in UTC", () => {
    expect(currentMonth(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
    expect(currentMonth(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01");
  });

  it("rounds to cents", () => {
    expect(roundCents(1.005)).toBe(1.01);
    expect(roundCents(0.004)).toBe(0);
    expect(roundCents(2.675)).toBe(2.68);
  });

  it("prices R2 at the constant", () => {
    expect(R2_USD_PER_GB_MONTH).toBe(0.015);
  });
});

describe("organizationSpend", () => {
  it("lists every organization with zeros for a month with no data, in one row each", async () => {
    const out = await organizationSpend("2026-12");
    expect(out.month).toBe("2026-12");
    expect(out.rows).toHaveLength(2);
    for (const r of out.rows) expect(r).toMatchObject({ aiUsd: 0, editorUsd: 0, aiCalls: 0 });
    expect(out.totals.aiUsd).toBe(0);
    // The seeded uploads are a few KB: well under a cent a month.
    expect(out.totals.storageUsd).toBe(0);
    expect(out.totals.totalUsd).toBe(0);
  });

  it("sums the month's platform-key spend per organization and cuts at UTC month boundaries", async () => {
    await ai(alpha.workspaceId, "0.100000", "2026-12-01T00:00:00Z"); // first instant: in
    await ai(alpha.workspaceId, "0.200000", "2026-12-31T23:59:59.999Z"); // last instant: in
    await ai(alpha.workspaceId, "9.000000", "2026-11-30T23:59:59.999Z"); // before: out
    await ai(alpha.workspaceId, "7.000000", "2027-01-01T00:00:00Z"); // next month: out
    await ai(beta.workspaceId, "0.400000", "2026-12-15T12:00:00Z");
    const out = await organizationSpend("2026-12");
    const by = (id: string) => out.rows.find((r) => r.workspaceId === id)!;
    expect(by(alpha.workspaceId)).toMatchObject({ aiUsd: 0.3, aiCalls: 2 });
    expect(by(beta.workspaceId).aiUsd).toBe(0.4);
    expect(out.totals.aiUsd).toBe(0.7);
    expect((await organizationSpend("2027-01")).totals.aiUsd).toBe(7);
  });

  it("an organization with usage but no storage still gets a row, and with storage but no usage too", async () => {
    const [bare] = await db.insert(schema.workspaces).values({ name: "Bare" }).returning();
    await ai(bare.id, "1.230000", "2026-12-10T00:00:00Z");
    await bigClip(beta, 100 * GIB);
    const out = await organizationSpend("2026-12");
    const bareRow = out.rows.find((r) => r.workspaceId === bare.id)!;
    expect(bareRow).toMatchObject({ name: "Bare", aiUsd: 1.23, storageBytes: 0, storageGb: 0, storageUsd: 0, totalUsd: 1.23 });
    const betaRow = out.rows.find((r) => r.workspaceId === beta.workspaceId)!;
    expect(betaRow.storageBytes).toBe(await workspaceStorageBytes(beta.workspaceId));
    expect(betaRow.storageGb).toBeCloseTo(100, 2);
    expect(betaRow.storageUsd).toBe(1.5);
    expect(betaRow.aiUsd).toBe(0);
  });

  it("rounds each figure to cents, and the total is the sum of the rounded parts", async () => {
    await ai(alpha.workspaceId, "0.004000", "2026-12-02T00:00:00Z");
    await ai(alpha.workspaceId, "0.004000", "2026-12-03T00:00:00Z"); // 0.008 -> 0.01
    await bigClip(alpha, 3 * GIB); // 3 GB * 0.015 = 0.045 -> 0.05 (plus a few KB)
    const out = await organizationSpend("2026-12");
    const a = out.rows.find((r) => r.workspaceId === alpha.workspaceId)!;
    expect(a.aiUsd).toBe(0.01);
    expect(a.storageUsd).toBe(0.05);
    expect(a.totalUsd).toBe(0.06);
  });

  it("includes cloud editor cost for the month (jobs with no recorded cost count as nothing)", async () => {
    await editorJob(alpha, "1.250000", "2026-12-05T00:00:00Z");
    await editorJob(alpha, "0.750000", "2026-12-06T00:00:00Z");
    await editorJob(alpha, null, "2026-12-07T00:00:00Z");
    await editorJob(alpha, "50.000000", "2026-11-30T23:59:59Z");
    const out = await organizationSpend("2026-12");
    expect(out.rows.find((r) => r.workspaceId === alpha.workspaceId)).toMatchObject({ editorUsd: 2, totalUsd: 2 });
    expect(out.totals.editorUsd).toBe(2);
  });

  it("sorts by total, highest first, then by name", async () => {
    const [zed] = await db.insert(schema.workspaces).values({ name: "Zed" }).returning();
    await ai(beta.workspaceId, "3.000000", "2026-12-02T00:00:00Z");
    await ai(alpha.workspaceId, "1.000000", "2026-12-02T00:00:00Z");
    await ai(zed.id, "1.000000", "2026-12-02T00:00:00Z");
    const names = (await organizationSpend("2026-12")).rows.map((r) => r.name);
    expect(names).toEqual(["Beta workspace", "Alpha workspace", "Zed"]);
  });
});

describe("serviceSpend", () => {
  it("lists the eight services in order, measured ones from the app and the rest entered, with no data", async () => {
    const out = await serviceSpend("2026-12");
    expect(out.rows.map((r) => r.service)).toEqual([...SERVICES]);
    expect(SERVICES).toEqual(["Anthropic (shared key)", "Cloudflare R2", "Supabase", "Vercel", "Editor compute", "Voyage", "Resend", "Music"]);
    expect(out.rows.map((r) => r.source)).toEqual(["measured", "measured", "entered", "entered", "entered", "entered", "entered", "entered"]);
    expect(out.rows.slice(2).every((r) => r.amountUsd === null && r.note === null)).toBe(true);
    expect(out.totalUsd).toBe(0);
  });

  it("measured rows come from the organization figures; entered rows from service_costs for that month only", async () => {
    await ai(alpha.workspaceId, "2.500000", "2026-12-02T00:00:00Z");
    await bigClip(beta, 200 * GIB);
    await saveServiceCost("2026-12", "Supabase", 25, "Pro plan");
    await saveServiceCost("2026-11", "Supabase", 99, null);
    await saveServiceCost("2026-12", "Resend", 20.456, null);
    const out = await serviceSpend("2026-12");
    const row = (name: string) => out.rows.find((r) => r.service === name)!;
    expect(row("Anthropic (shared key)")).toMatchObject({ source: "measured", amountUsd: 2.5 });
    expect(row("Cloudflare R2")).toMatchObject({ source: "measured", amountUsd: 3 });
    expect(row("Supabase")).toMatchObject({ source: "entered", amountUsd: 25, note: "Pro plan" });
    expect(row("Resend").amountUsd).toBe(20.46);
    expect(row("Vercel").amountUsd).toBeNull();
    expect(out.totalUsd).toBe(50.96);
    expect((await serviceSpend("2026-11")).rows.find((r) => r.service === "Supabase")?.amountUsd).toBe(99);
  });

  it("saving again replaces the amount and the note, and clears a note", async () => {
    await saveServiceCost("2026-12", "Vercel", 20, "first");
    await saveServiceCost("2026-12", "Vercel", 40, null);
    const rows = await db.select().from(schema.serviceCosts);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ month: "2026-12-01", service: "Vercel", amountUsd: "40.00", source: "entered", note: null });
  });

  it("refuses a measured service, an unknown one, a bad month and a bad amount", async () => {
    await expect(saveServiceCost("2026-12", "Cloudflare R2", 5, null)).rejects.toThrow();
    await expect(saveServiceCost("2026-12", "Stripe", 5, null)).rejects.toThrow();
    await expect(saveServiceCost("2026-13", "Vercel", 5, null)).rejects.toThrow();
    await expect(saveServiceCost("2026-12", "Vercel", -1, null)).rejects.toThrow();
    await expect(saveServiceCost("2026-12", "Vercel", Number.NaN, null)).rejects.toThrow();
    expect(await db.select().from(schema.serviceCosts)).toHaveLength(0);
  });
});
