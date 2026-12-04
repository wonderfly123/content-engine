/**
 * People in a brand's footage against a real (in-memory) Postgres: one name per brand, tags that never cross brands
 * (two brands of the SAME workspace, which the separation tests do not cover), counts, removal, the library's person
 * filter and facet, and the pure rules the page shares.
 */
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedWorkspace, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  for (const key of ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"]) delete process.env[key];
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});

import {
  BULK_TAG_MAX, bulkTagSchema, createPerson, createPersonSchema, deletePerson, findPerson, listPeople, matchPersonName, peopleOfAsset,
  PersonNameTakenError, photoUrlOf, tagAsset, tagAssets, untagAsset, untagAssets, updatePerson, updatePersonSchema,
} from "../people";
import { initialsOf, MAX_PERSON_PHOTO_BYTES, photoRefusal } from "../people-rules";
import { countAssets, facetCounts, listPage } from "../list";
import { listAssetsQuerySchema } from "../types";

let db: TestDb;
let a: Seeded;
let brandA: string;
let brandB: string;

const newBrand = async (slug: string) => (await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: slug, slug, status: "active" }).returning())[0].id;
const newAsset = async (brandId: string, label: string, extra: Partial<typeof schema.assets.$inferInsert> = {}) =>
  (await db.insert(schema.assets).values({ brandId, kind: "image", label, storageUrl: "r2://x", ...extra }).returning())[0].id;
const tagRows = async (personId: string) => (await db.select().from(schema.assetPeople).where(eq(schema.assetPeople.personId, personId))).map((r) => r.assetId).sort();

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  brandA = await newBrand("people-a");
  brandB = await newBrand("people-b");
});

describe("people of a brand", () => {
  it("one name per brand, any case; the same name is fine in another brand", async () => {
    const jordan = await createPerson(brandA, { name: "  Jordan   Millhausen " });
    expect(jordan.name).toBe("Jordan Millhausen");
    await expect(createPerson(brandA, { name: "jordan millhausen" })).rejects.toBeInstanceOf(PersonNameTakenError);
    await expect(createPerson(brandB, { name: "Jordan Millhausen" })).resolves.toMatchObject({ brandId: brandB });
  });

  it("renames, refusing a name another person of the brand has, and never touches another brand's person", async () => {
    const corey = await createPerson(brandA, { name: "Corey" });
    await createPerson(brandA, { name: "Sam" });
    await expect(updatePerson(corey.id, brandA, { name: "SAM" })).rejects.toBeInstanceOf(PersonNameTakenError);
    expect(await updatePerson(corey.id, brandA, { name: "Corey B", notes: "Videographer" })).toMatchObject({ name: "Corey B", notes: "Videographer" });
    expect(await updatePerson(corey.id, brandB, { name: "Taken over" })).toBeNull();
    expect((await db.select().from(schema.brandPeople).where(eq(schema.brandPeople.id, corey.id)))[0].name).toBe("Corey B");
  });

  it("validates names, ids and the bulk size at the boundary", () => {
    expect(createPersonSchema.safeParse({ brandId: brandA, name: "" }).success).toBe(false);
    expect(createPersonSchema.safeParse({ brandId: brandA, name: "x".repeat(81) }).success).toBe(false);
    expect(createPersonSchema.safeParse({ brandId: "not-a-uuid", name: "Jo" }).success).toBe(false);
    expect(updatePersonSchema.safeParse({ photo: "r2://x" }).success).toBe(false);
    const ids = (n: number) => Array.from({ length: n }, () => crypto.randomUUID());
    const base = { brandId: brandA, personId: crypto.randomUUID() };
    expect(bulkTagSchema.safeParse({ ...base, assetIds: ids(BULK_TAG_MAX) }).success).toBe(true);
    expect(bulkTagSchema.safeParse({ ...base, assetIds: ids(BULK_TAG_MAX + 1) }).success).toBe(false);
    expect(bulkTagSchema.safeParse({ ...base, assetIds: [] }).success).toBe(false);
    expect(bulkTagSchema.safeParse({ ...base, assetIds: ["nope"] }).success).toBe(false);
  });
});

describe("tags", () => {
  it("tags and untags one asset, and lists the people on it", async () => {
    const p = await createPerson(brandA, { name: "Tagged one" });
    const asset = await newAsset(brandA, "Pour");
    expect(await tagAsset(asset, brandA, p.id, a.user.userId)).toBe(true);
    expect(await tagAsset(asset, brandA, p.id, a.user.userId)).toBe(true); // twice is fine, one row
    expect(await peopleOfAsset(asset, brandA)).toEqual([{ id: p.id, name: "Tagged one", photoUrl: null, source: "person", confidence: null }]);
    expect(await untagAsset(asset, brandA, p.id)).toBe(true);
    expect(await peopleOfAsset(asset, brandA)).toEqual([]);
  });

  it("never puts a person of brand A on an asset of brand B, one at a time or in bulk", async () => {
    const pA = await createPerson(brandA, { name: "Only A" });
    const assetB = await newAsset(brandB, "B clip");
    const assetA = await newAsset(brandA, "A clip");
    // Checked against brand B (the asset's): the person is not B's.
    expect(await tagAsset(assetB, brandB, pA.id, null)).toBe(false);
    // Checked against brand A (the person's): the asset is not A's.
    expect(await tagAsset(assetB, brandA, pA.id, null)).toBe(false);
    expect(await tagAssets(brandB, pA.id, [assetB], null)).toBeNull();
    expect(await tagAssets(brandA, pA.id, [assetA, assetB], null)).toEqual({ done: 1, skipped: 1 });
    expect(await tagRows(pA.id)).toEqual([assetA]);
    expect(await untagAssets(brandB, pA.id, [assetA])).toBeNull();
    expect(await tagRows(pA.id)).toEqual([assetA]);
  });

  it("counts live assets per person, and removing a person removes their tags but never the assets", async () => {
    const p = await createPerson(brandA, { name: "Counted" });
    const live = await newAsset(brandA, "Live");
    const archived = await newAsset(brandA, "Archived", { archived: true });
    await tagAssets(brandA, p.id, [live, archived], null);
    expect((await listPeople(brandA)).find((x) => x.id === p.id)?.assetCount).toBe(1);
    expect((await listPeople(brandB)).some((x) => x.id === p.id)).toBe(false);
    expect(await deletePerson(p.id, brandB)).toBeNull();
    expect(await deletePerson(p.id, brandA)).toEqual({ photo: null, extraPhotos: [], tagsRemoved: 2 });
    expect(await tagRows(p.id)).toEqual([]);
    expect(await db.select({ id: schema.assets.id }).from(schema.assets).where(eq(schema.assets.id, live))).toHaveLength(1);
  });
});

describe("the library's person filter", () => {
  it("filters by person (every person given) and counts people in the facets", async () => {
    const brand = await newBrand("people-filter");
    const jo = await createPerson(brand, { name: "Jo" });
    const max = await createPerson(brand, { name: "Max" });
    const both = await newAsset(brand, "Both");
    const onlyJo = await newAsset(brand, "Only Jo");
    await newAsset(brand, "Nobody");
    await tagAssets(brand, jo.id, [both, onlyJo], null);
    await tagAssets(brand, max.id, [both], null);
    const q = (person: string[]) => listAssetsQuerySchema.parse({ brandId: brand, person });
    expect((await listPage(q([jo.id]))).map((r) => r.label).sort()).toEqual(["Both", "Only Jo"]);
    expect((await listPage(q([jo.id, max.id]))).map((r) => r.label)).toEqual(["Both"]);
    expect(await countAssets(q([max.id]))).toBe(1);
    // A person of another brand finds nothing here.
    const other = await createPerson(brandB, { name: "Elsewhere" });
    expect(await countAssets(q([other.id]))).toBe(0);
    const facets = await facetCounts(q([max.id]));
    // The people group ignores its own filter, so both people keep their counts.
    expect(facets.people).toEqual([{ id: jo.id, name: "Jo", count: 2 }, { id: max.id, name: "Max", count: 1 }]);
  });
});

describe("finding a person by name or id (the connector)", () => {
  it("matches an exact name first, then a unique part of one, and says when several match", async () => {
    const people = [{ name: "Jordan Millhausen" }, { name: "Jordan" }, { name: "Corey Black" }];
    expect(matchPersonName(people, "jordan")).toEqual([{ name: "Jordan" }]);
    expect(matchPersonName(people, "corey")).toEqual([{ name: "Corey Black" }]);
    expect(matchPersonName(people, "o")).toHaveLength(3);
    expect(matchPersonName(people, "  ")).toEqual([]);
    const brand = await newBrand("people-find");
    const p = await createPerson(brand, { name: "Corey Black" });
    expect(await findPerson(brand, "corey")).toMatchObject({ person: { id: p.id } });
    expect(await findPerson(brand, p.id)).toMatchObject({ person: { id: p.id } });
    expect(await findPerson(brandB, p.id)).toEqual({ person: null, ambiguous: [] });
  });
});

describe("pure rules", () => {
  it("initials for a card with no photo", () => {
    expect(initialsOf("Jordan Millhausen")).toBe("JM");
    expect(initialsOf("corey")).toBe("C");
    expect(initialsOf("Mary Ann van Dyke")).toBe("MD");
    expect(initialsOf("  ")).toBe("?");
  });

  it("photos: images only, up to 10 MB", () => {
    expect(photoRefusal({ name: "face.jpg", type: "image/jpeg", size: 1000 })).toBeNull();
    expect(photoRefusal({ name: "IMG_1.HEIC", type: "", size: 1000 })).toBeNull();
    expect(photoRefusal({ name: "face.jpg", type: "image/jpeg", size: MAX_PERSON_PHOTO_BYTES + 1 })).toMatchObject({ status: 413 });
    expect(photoRefusal({ name: "clip.mov", type: "video/quicktime", size: 1000 })).toMatchObject({ status: 415 });
    expect(photoRefusal({ name: "notes.pdf", type: "", size: 1000 })).toMatchObject({ status: 415 });
  });

  it("never hands out a storage key or a plain http link as a photo", () => {
    expect(photoUrlOf(null)).toBeNull();
    expect(photoUrlOf("http://example.test/a.jpg")).toBeNull();
    expect(photoUrlOf("https://example.test/a.jpg")).toBe("https://example.test/a.jpg");
    // Storage is not configured in tests: an r2:// photo gives no link rather than the key.
    expect(photoUrlOf("r2://ws/x/people/y/z.jpg")).toBeNull();
  });
});
