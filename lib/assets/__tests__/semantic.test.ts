/**
 * Hybrid search (keywords first, then nearest in meaning) through the real route and an in-memory Postgres.
 * Vectors are made by hand: an asset "at similarity s" to the search has its vector at that cosine to the query's. Voyage is mocked.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, type TestDb } from "@/app/api/__tests__/separation/world";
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
vi.mock("@/lib/auth/workspace", () => {
  class AccessError extends Error {}
  return { AccessError, guard: <A extends unknown[]>(h: (...a: A) => unknown) => h, requireBrand: async (brandId: string) => ({ brandId, slug: "library", workspaceId: "w" }) };
});
const voyage = vi.hoisted(() => ({ configured: true, embedQuery: vi.fn() }));
vi.mock("@/lib/embeddings/voyage", async () => ({
  ...(await vi.importActual<typeof import("@/lib/embeddings/voyage")>("@/lib/embeddings/voyage")),
  voyageConfigured: () => voyage.configured,
  embedQuery: (t: string) => voyage.embedQuery(t),
}));

import { GET } from "@/app/api/assets/route";
import { SEMANTIC_LIMIT, SIMILARITY_THRESHOLD, SIMILARITY_WINDOW, clearQueryCache } from "../semantic";
import { facetCounts, getAssetRow } from "../list";
import { listAssetsQuerySchema } from "../types";

let db: TestDb;
let brandId: string;
let otherBrandId: string;
const QUERY = Array.from({ length: 512 }, (_, i) => (i === 0 ? 1 : 0));
/** A vector whose cosine similarity to the query is `s`. */
const at = (s: number) => Array.from({ length: 512 }, (_, i) => (i === 0 ? s : i === 1 ? Math.sqrt(1 - s * s) : 0));
const ids: Record<string, string> = {};

async function add(key: string, values: Partial<typeof schema.assets.$inferInsert>, sim: number | null, brand = brandId) {
  const [row] = await db
    .insert(schema.assets)
    .values({ brandId: brand, kind: "image", storageUrl: "https://x.test/a.jpg", label: key, ...values, ...(sim === null ? {} : { embedding: at(sim), embeddedTextHash: "h" }) })
    .returning({ id: schema.assets.id });
  ids[key] = row.id;
}

type Page = { assets: Array<{ label: string; match?: string }>; total: number; hasMore: boolean; facets?: { kinds: Array<{ value: string; count: number }> } };
const search = async (params: string, brand = brandId): Promise<Page> => {
  const res = await GET({ nextUrl: new URL(`http://localhost/api/assets?brandId=${brand}&${params}`) } as never);
  return (await res.json()) as Page;
};
const names = (r: Page) => r.assets.map((a) => a.label);

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  [{ id: brandId }, { id: otherBrandId }] = await db
    .insert(schema.brands)
    .values([
      { workspaceId: a.workspaceId, name: "Library", slug: "library", status: "active" },
      { workspaceId: a.workspaceId, name: "Other", slug: "other", status: "active" },
    ])
    .returning();
  const day = (n: number) => new Date(Date.UTC(2026, 10, n));
  // Keyword matches (the word "toast" is in the title): the chosen sort orders them, not their closeness.
  await add("Toast one", { createdAt: day(1) }, 0.1);
  // Toast two is the best score in the library (0.45), so every similar result must lie within the window below it.
  await add("Toast two", { createdAt: day(2) }, 0.45);
  await add("Toast without vector", { createdAt: day(3) }, null);
  // Found by meaning only.
  await add("Cheers with glasses", { createdAt: day(4) }, 0.44);
  await add("Dancing", { createdAt: day(5) }, 0.42);
  await add("Barely over", { createdAt: day(6) }, SIMILARITY_THRESHOLD + 0.01);
  await add("Barely under", { createdAt: day(7) }, SIMILARITY_THRESHOLD - 0.01);
  await add("Unrelated", { createdAt: day(8) }, 0.05);
  await add("No vector yet", { createdAt: day(9) }, null);
  // Close in meaning but outside the view or another filter.
  await add("Archived cheers", { archived: true, createdAt: day(10) }, 0.95);
  await add("Finished cheers", { section: "finished_edits", createdAt: day(11) }, 0.95);
  await add("Posted cheers", { source: "imported_from_post", createdAt: day(12) }, 0.95);
  await add("Video cheers", { kind: "video", createdAt: day(13) }, 0.95);
  await add("Tagging failed cheers", { describeStatus: "failed", createdAt: day(14) }, 0.95);
  // Another brand, closer than anything.
  await add("Other brand cheers", {}, 1, otherBrandId);
  await add("Other brand toast", {}, 1, otherBrandId);
});

beforeEach(() => {
  clearQueryCache();
  voyage.configured = true;
  voyage.embedQuery.mockReset().mockResolvedValue(QUERY);
});

describe("hybrid search", () => {
  it("lists keyword matches first in the chosen sort, then the similar ones by closeness, and marks each", async () => {
    const r = await search("search=toast&kind=image");
    expect(names(r)).toEqual(["Toast without vector", "Toast two", "Toast one", "Cheers with glasses", "Dancing", "Barely over"]);
    expect(r.assets.map((a) => a.match)).toEqual(["exact", "exact", "exact", "similar", "similar", "similar"]);
    expect(names(await search("search=toast&kind=image&sort=oldest"))).toEqual(["Toast one", "Toast two", "Toast without vector", "Cheers with glasses", "Dancing", "Barely over"]);
  });

  it("total and the facet counts describe the combined set", async () => {
    const r = await search("search=toast&kind=image&facets=true&limit=1");
    expect(r.total).toBe(6);
    expect(r.facets?.kinds).toEqual([{ value: "image", count: 6 }]);
    // Without the meaning-based half, the same query counts the keyword matches only.
    const q = { ...listAssetsQuerySchema.parse({ brandId, search: "toast" }), semanticIds: null };
    expect((await facetCounts(q)).kinds).toEqual([{ value: "image", count: 3 }]);
  });

  it("pages over the combined list without gaps or repeats", async () => {
    const all = names(await search("search=toast&kind=image"));
    const paged: string[] = [];
    for (let offset = 0; offset < all.length; offset += 4) paged.push(...names(await search(`search=toast&kind=image&limit=4&offset=${offset}`)));
    expect(paged).toEqual(all);
    expect((await search("search=toast&kind=image&limit=4&offset=4")).hasMore).toBe(false);
    expect((await search("search=toast&kind=image&limit=4")).hasMore).toBe(true);
  });

  it("only assets at or above the threshold are added", async () => {
    const found = names(await search("search=toast&kind=image"));
    expect(found).toContain("Barely over");
    for (const left of ["Barely under", "Unrelated", "No vector yet"]) expect(found).not.toContain(left);
  });

  it("respects the other filters and the view rules: archived, finished, posted, kind, needs review", async () => {
    const found = names(await search("search=toast"));
    for (const hidden of ["Archived cheers", "Finished cheers", "Posted cheers", "Tagging failed cheers"]) expect(found).not.toContain(hidden);
    expect(found).toContain("Video cheers");
    expect(names(await search("search=toast&kind=video"))).toEqual(["Video cheers"]);
    expect(names(await search("search=toast&archived=true"))).toEqual(["Archived cheers"]);
    expect(names(await search("search=toast&finished=true"))).toEqual(["Finished cheers"]);
    expect(names(await search("search=toast&posted=true"))).toEqual(["Posted cheers"]);
    expect(names(await search("search=toast&needsTagging=true"))).toEqual(["Tagging failed cheers"]);
  });

  it("never returns another brand's assets, however close", async () => {
    const found = names(await search("search=toast"));
    expect(found.filter((n) => n.startsWith("Other brand"))).toHaveLength(0);
    // And the other brand sees its own, not this brand's.
    const other = names(await search("search=toast", otherBrandId));
    expect(other).toEqual(expect.arrayContaining(["Other brand toast", "Other brand cheers"]));
    expect(other.filter((n) => !n.startsWith("Other brand"))).toHaveLength(0);
  });

  /** A fresh brand holding one asset per similarity, searched by words that match no title. */
  async function windowSearch(slug: string, sims: number[]): Promise<string[]> {
    const [{ id: brand }] = await db.insert(schema.brands).values({ workspaceId: (await db.select().from(schema.brands).limit(1))[0].workspaceId, name: slug, slug, status: "active" }).returning();
    await db.insert(schema.assets).values(sims.map((s) => ({ brandId: brand, kind: "image" as const, storageUrl: "https://x.test/a.jpg", label: `S${s}`, embedding: at(s), embeddedTextHash: "h" })));
    return names(await search("search=nomatchwords&limit=200", brand));
  }

  it("leaves out a result above the threshold that is more than the window below the best", async () => {
    const best = 0.8;
    const far = best - SIMILARITY_WINDOW - 0.03; // 0.7: above the threshold, outside the window
    expect(far).toBeGreaterThan(SIMILARITY_THRESHOLD);
    expect(await windowSearch("window-out", [best, far])).toEqual(["S0.8"]);
  });

  it("keeps a result within the window of the best and above the threshold", async () => {
    const best = 0.8;
    const near = best - SIMILARITY_WINDOW + 0.02; // 0.75: inside the window
    expect(await windowSearch("window-in", [best, near])).toEqual(["S0.8", "S0.75"]);
  });

  it("returns nothing similar when even the best score is below the threshold", async () => {
    const best = SIMILARITY_THRESHOLD - 0.05;
    expect(await windowSearch("window-none", [best, best - 0.02])).toEqual([]);
  });

  it("adds at most SEMANTIC_LIMIT similar assets", async () => {
    const [{ id: bulkBrand }] = await db.insert(schema.brands).values({ workspaceId: (await db.select().from(schema.brands).limit(1))[0].workspaceId, name: "Bulk", slug: "bulk", status: "active" }).returning();
    const rows = Array.from({ length: SEMANTIC_LIMIT + 10 }, (_, i) => ({ brandId: bulkBrand, kind: "image" as const, storageUrl: "https://x.test/a.jpg", label: `Bulk ${i}`, embedding: at(0.6), embeddedTextHash: "h" }));
    await db.insert(schema.assets).values(rows);
    const body = await search("search=nomatchwords&limit=200", bulkBrand);
    expect(body.assets).toHaveLength(SEMANTIC_LIMIT);
    expect(body.total).toBe(SEMANTIC_LIMIT);
  });

  it("asks Voyage once for identical searches", async () => {
    await search("search=toast");
    await search("search=Toast&offset=0");
    await search("search=%20toast%20&facets=true&limit=1");
    expect(voyage.embedQuery).toHaveBeenCalledTimes(1);
    await search("search=cheers");
    expect(voyage.embedQuery).toHaveBeenCalledTimes(2);
  });

  it("without a search it does not call Voyage and marks nothing", async () => {
    const r = await search("kind=image");
    expect(voyage.embedQuery).not.toHaveBeenCalled();
    expect(r.assets.every((a) => a.match === undefined)).toBe(true);
  });

  it("falls back to keywords alone when Voyage fails: no similar results, no error, every row exact", async () => {
    voyage.embedQuery.mockRejectedValue(new Error("Voyage answered HTTP 503."));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const r = await search("search=toast&kind=image");
    expect(names(r)).toEqual(["Toast without vector", "Toast two", "Toast one"]);
    expect(r.assets.every((a) => a.match === "exact")).toBe(true);
    expect(r.total).toBe(3);
  });

  it("falls back the same way without a key, and does not call Voyage", async () => {
    voyage.configured = false;
    const r = await search("search=toast&kind=image");
    expect(names(r)).toEqual(["Toast without vector", "Toast two", "Toast one"]);
    expect(voyage.embedQuery).not.toHaveBeenCalled();
  });

  it("a failed Voyage call is not remembered: the next search tries again", async () => {
    voyage.embedQuery.mockRejectedValueOnce(new Error("down")).mockResolvedValue(QUERY);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(names(await search("search=toast&kind=image"))).toHaveLength(3);
    expect(names(await search("search=toast&kind=image"))).toHaveLength(6);
  });
});

describe("the vector never leaves the server", () => {
  it("is not in the list, with or without a search, nor in the detail", async () => {
    for (const params of ["search=toast", "kind=image", "search=toast&facets=true"]) {
      const text = JSON.stringify(await search(params));
      expect(text).not.toContain("embedding");
      expect(text).not.toContain("embeddedTextHash");
    }
    const row = await getAssetRow(ids["Cheers with glasses"], brandId);
    expect(row).not.toBeNull();
    expect(Object.keys(row as object)).not.toContain("embedding");
    expect(Object.keys(row as object)).not.toContain("embeddedTextHash");
  });
});
