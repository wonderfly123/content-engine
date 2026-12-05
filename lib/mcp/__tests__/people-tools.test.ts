/**
 * The connector's people reads against a real (in-memory) Postgres: list_people, search_assets by person (name or id)
 * with each asset's people, get_asset's people, and that another brand's person or asset never comes through.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedWorkspace, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";
import type { Access } from "@/lib/auth/access";
import type { ToolContext } from "../run-tool";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  for (const key of ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET", "VOYAGE_API_KEY"]) delete process.env[key];
  return { current: null as unknown };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));

import { getAsset, listPeopleTool, searchAssets } from "../tools/assets";
import { createPerson, tagAssets } from "@/lib/assets/people";
import { upsertAutoMatches } from "@/lib/assets/people-auto";

let db: TestDb;
let a: Seeded;
let brandA: string;
let brandB: string;
let jordan: string;
let clip: string;
let otherClip: string;

const ctx = (brandId: string): ToolContext => ({
  user: state.current as Access,
  workspaceId: a.workspaceId,
  role: "organization_admin",
  level: "read",
  brand: { id: brandId, slug: brandId === brandA ? "mcp-a" : "mcp-b", name: "Brand", workspaceId: a.workspaceId, role: "organization_admin" },
});
type Found = { assets?: Array<{ id: string; label: string; people: string[] }>; error?: string };

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  state.current = a.user;
  [{ id: brandA }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "A", slug: "mcp-a", status: "active" }).returning();
  [{ id: brandB }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "B", slug: "mcp-b", status: "active" }).returning();
  const asset = async (brandId: string, label: string) => (await db.insert(schema.assets).values({ brandId, kind: "video", label, storageUrl: "https://files.test/clip.mp4" }).returning())[0].id;
  clip = await asset(brandA, "Jordan pours");
  await asset(brandA, "Empty bar");
  otherClip = await asset(brandB, "Other brand clip");
  jordan = (await createPerson(brandA, { name: "Jordan Millhausen" })).id;
  const corey = (await createPerson(brandA, { name: "Corey" })).id;
  await tagAssets(brandA, jordan, [clip], null);
  await tagAssets(brandA, corey, [clip], null);
  await createPerson(brandB, { name: "Jordan Millhausen" });
});

describe("list_people", () => {
  it("lists the brand's people with their asset counts, and only that brand's", async () => {
    const out = (await listPeopleTool.handler({}, ctx(brandA))) as { people: Array<{ name: string; assetCount: number; photo: string | null }> };
    expect(out.people.map((p) => [p.name, p.assetCount])).toEqual([["Corey", 1], ["Jordan Millhausen", 1]]);
    expect(out.people.every((p) => p.photo === null)).toBe(true);
  });
});

describe("search_assets by person", () => {
  it("finds footage of a person by part of the name or by id, with each asset's people", async () => {
    const byName = (await searchAssets.handler({ person: "jordan" }, ctx(brandA))) as Found;
    expect(byName.assets?.map((x) => x.label)).toEqual(["Jordan pours"]);
    expect(byName.assets?.[0].people).toEqual(["Corey", "Jordan Millhausen"]);
    const byId = (await searchAssets.handler({ person: jordan }, ctx(brandA))) as Found;
    expect(byId.assets?.map((x) => x.id)).toEqual([clip]);
    const all = (await searchAssets.handler({}, ctx(brandA))) as Found;
    expect(all.assets?.find((x) => x.label === "Empty bar")?.people).toEqual([]);
  });

  it("answers plainly for nobody, and never uses another brand's person", async () => {
    expect(((await searchAssets.handler({ person: "Sam" }, ctx(brandA))) as Found).error).toMatch(/No one called "Sam"/);
    // Brand B's Jordan is tagged in nothing, so brand B finds nothing; brand A's Jordan id means nothing in brand B.
    expect(((await searchAssets.handler({ person: "Jordan" }, ctx(brandB))) as Found).assets).toEqual([]);
    expect(((await searchAssets.handler({ person: jordan }, ctx(brandB))) as Found).error).toMatch(/No one called/);
  });
});

describe("on-screen times from face matching", () => {
  it("lists when each person is on screen in a video; suggestions are not people on it", async () => {
    const brand = (await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "C", slug: "mcp-c", status: "active" }).returning())[0].id;
    const video = (await db.insert(schema.assets).values({ brandId: brand, kind: "video", label: "Bar shift", storageUrl: "https://files.test/b.mp4" }).returning())[0].id;
    const sam = (await createPerson(brand, { name: "Sam" })).id;
    const kim = (await createPerson(brand, { name: "Kim" })).id;
    const ranges = [{ start: 4, end: 11 }, { start: 20, end: 31 }];
    await upsertAutoMatches(brand, [{ assetId: video, matches: [
      { personId: sam, status: "tagged", confidence: 0.5, ranges, secondsOnScreen: 18 },
      { personId: kim, status: "suggested", confidence: 0.32, ranges: [{ start: 1, end: 2 }], secondsOnScreen: 1 },
    ] }], [sam, kim]);
    const c = { ...ctx(brand), brand: { ...ctx(brand).brand!, id: brand, slug: "mcp-c" } };
    const found = (await searchAssets.handler({ person: "sam" }, c)) as { assets: Array<{ people: string[]; onScreen?: unknown[] }> };
    expect(found.assets[0].people).toEqual(["Sam"]);
    expect(found.assets[0].onScreen).toEqual([{ person: "Sam", personId: sam, seconds: 18, ranges, foundBy: "face match" }]);
    expect(((await searchAssets.handler({ person: "kim" }, c)) as Found).assets).toEqual([]);
    const one = (await getAsset.handler({ assetId: video }, c)) as { onScreen?: Array<{ ranges: unknown }> };
    expect(one.onScreen?.[0].ranges).toEqual(ranges);
    // A hand-tagged clip with no face-match times has no onScreen at all.
    const plain = (await getAsset.handler({ assetId: clip }, ctx(brandA))) as Record<string, unknown>;
    expect(plain).not.toHaveProperty("onScreen");
  });
});

describe("get_asset", () => {
  it("returns the people on the asset, and refuses an asset of another brand", async () => {
    const out = (await getAsset.handler({ assetId: clip }, ctx(brandA))) as { people: string[] };
    expect(out.people).toEqual(["Corey", "Jordan Millhausen"]);
    await expect(getAsset.handler({ assetId: otherClip }, ctx(brandA))).rejects.toMatchObject({ status: 404 });
  });
});
