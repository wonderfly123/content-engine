/** /api/brands/[id]/app-colors and the settings merge behind it: who may change them, what is accepted, nothing else clobbered. */
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PATCH, POST } from "@/app/api/brands/[id]/app-colors/route";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import { brandAppColors, lookForColors, saveSuggestedColors } from "@/lib/brands/app-colors-store";
import { runResearchJob } from "@/lib/onboarding/flow-store";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { current: null as unknown, found: [] as string[] };
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({
  getAccess: async () => state.current,
  requireSupport: async () => {
    throw new Error("Nekter Support only.");
  },
}));
vi.mock("@/lib/brands/site-colors", () => ({ findSiteColors: async () => state.found }));

let db: TestDb;
let owner: Seeded;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  await db.execute(sql.raw(`truncate table ${(await tableNames(db)).map((n) => `"${n}"`).join(", ")} cascade`));
  owner = await seedWorkspace(db, "Owner", "00000000-0000-4000-8000-00000000000a");
  state.current = owner.user;
  state.found = [];
  await db.execute(sql`update brands set settings_json = '{"textColor":"white","musicSeeded":true}'::jsonb where id = ${owner.brandId}`);
});

const settings = async () => {
  const res = await db.execute(sql`select settings_json from brands where id = ${owner.brandId}`);
  return ((res as unknown as { rows: Array<{ settings_json: Record<string, unknown> }> }).rows ?? (res as unknown as Array<{ settings_json: Record<string, unknown> }>))[0]!.settings_json;
};
const ctx = () => ({ params: Promise.resolve({ id: owner.brandId }) });
const req = (method: string, body?: unknown) => new NextRequest("http://localhost/api", { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const setRole = (role: string) => db.execute(sql`update workspace_members set role = ${role}`);
const website = () => db.execute(sql`update brands set website_url = 'https://shop.test' where id = ${owner.brandId}`);

describe("the settings merge", () => {
  it("switches suggested colours on and keeps every other setting", async () => {
    await saveSuggestedColors(owner.brandId, ["#ffd400", "#1a4fd6"]);
    const s = await settings();
    expect(s).toMatchObject({ textColor: "white", musicSeeded: true, appColors: { status: "suggested", found: ["#ffd400", "#1a4fd6"] } });
    expect((s.appColors as { accent: string }).accent).not.toBe("#ffd400");
  });

  it("saves nothing when nothing was found", async () => {
    await saveSuggestedColors(owner.brandId, []);
    expect(await settings()).toEqual({ textColor: "white", musicSeeded: true });
  });

  it("never overrides an answer when research runs again", async () => {
    await PATCH(req("PATCH", { status: "off" }), ctx());
    await saveSuggestedColors(owner.brandId, ["#1a4fd6"]);
    expect((await settings()).appColors).toEqual({ status: "off", found: ["#1a4fd6"] });
    await PATCH(req("PATCH", { status: "kept", accent: "#00796b" }), ctx());
    await saveSuggestedColors(owner.brandId, ["#c2185b"]);
    expect((await settings()).appColors).toEqual({ status: "kept", accent: "#00796b", found: ["#c2185b"] });
  });

  it("never fails when looking does", async () => {
    expect(await lookForColors("https://shop.test", async () => { throw new Error("down"); })).toEqual([]);
    expect(await lookForColors(undefined, async () => ["#1a4fd6"])).toEqual([]);
  });
});

describe("onboarding research", () => {
  it("saves the website's colours after the draft, keeping both", async () => {
    await website();
    await runResearchJob(owner.brandId, () => async () => { throw new Error("no network"); }, async () => ["#1a4fd6"]);
    const s = await settings();
    expect(s.appColors).toEqual({ status: "suggested", accent: "#1a4fd6", found: ["#1a4fd6"] });
    expect(s.onboarding).toMatchObject({ research: { status: "done" } });
  });

  it("still finishes when looking for colours fails", async () => {
    await website();
    await runResearchJob(owner.brandId, () => async () => { throw new Error("no network"); }, async () => { throw new Error("down"); });
    const s = await settings();
    expect(s.appColors).toBeUndefined();
    expect(s.onboarding).toMatchObject({ research: { status: "done" } });
  });
});

describe("PATCH", () => {
  it("keeps the found list, and off removes the accent", async () => {
    await saveSuggestedColors(owner.brandId, ["#1a4fd6"]);
    const res = await PATCH(req("PATCH", { status: "off" }), ctx());
    expect(res.status).toBe(200);
    expect((await brandAppColors(owner.brandId))!.appColors).toEqual({ status: "off", found: ["#1a4fd6"] });
    expect(await settings()).toMatchObject({ textColor: "white", musicSeeded: true });
  });

  it("refuses anything that is not a choice", async () => {
    for (const body of [{}, { status: "kept" }, { status: "kept", accent: "red" }, { status: "suggested", accent: "#1a4fd6" }, { status: "kept", accent: "#1a4fd6;x" }, undefined]) {
      expect((await PATCH(req("PATCH", body), ctx())).status, JSON.stringify(body)).toBe(400);
    }
    expect((await settings()).appColors).toBeUndefined();
  });

  it("is a brand admin's: editors and viewers are refused, and can still read", async () => {
    for (const role of ["editor", "viewer"]) {
      await setRole(role);
      expect((await PATCH(req("PATCH", { status: "off" }), ctx())).status, role).toBe(403);
      expect((await POST(req("POST"), ctx())).status, role).toBe(403);
      expect(await (await GET(req("GET"), ctx())).json()).toMatchObject({ appColors: null, canEdit: false });
    }
    await setRole("brand_admin");
    expect((await PATCH(req("PATCH", { status: "off" }), ctx())).status).toBe(200);
  });
});

describe("POST (get colours from my website)", () => {
  it("needs a website", async () => {
    expect((await POST(req("POST"), ctx())).status).toBe(409);
  });

  it("switches on the best colour as the person's own choice", async () => {
    await website();
    state.found = ["#1a4fd6", "#00796b"];
    expect(await (await POST(req("POST"), ctx())).json()).toMatchObject({ found: state.found, appColors: { status: "kept", accent: "#1a4fd6" } });
  });

  it("changes nothing when the website has no colours", async () => {
    await website();
    expect(await (await POST(req("POST"), ctx())).json()).toMatchObject({ found: [], appColors: null });
    expect(await settings()).toEqual({ textColor: "white", musicSeeded: true });
  });
});
