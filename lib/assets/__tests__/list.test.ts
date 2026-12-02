/**
 * The library listing against a real (in-memory) Postgres: filters, search, sort, paging and facet counts,
 * with the event's facts read through the asset's event.
 */
import { and } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedWorkspace, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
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

import { buildConditions, countAssets, escapeLike, facetCounts, getAssetRow, listPage, orderFor, queryObject } from "../list";
import { listAssetsQuerySchema, type ListAssetsQuery } from "../types";

let db: TestDb;
let a: Seeded;
let brandId: string;
let bloom: string;
let aloha: string;

const q = (params: Record<string, string | string[]>): ListAssetsQuery => listAssetsQuerySchema.parse({ brandId, ...params });
const labels = async (query: ListAssetsQuery) => (await listPage(query)).map((r) => r.label);

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  // A brand of its own, so the seeded world's asset does not mix in.
  [{ id: brandId }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Library", slug: "library", status: "active" }).returning();
  [{ id: bloom }] = await db.insert(schema.assetEvents).values({ brandId, name: "Bloomingdale's", month: "2026-05", eventDate: "2026-05-16", client: "Bloomingdale's", eventType: "brand_activation", usageRights: "needs_client_ok" }).returning();
  [{ id: aloha }] = await db.insert(schema.assetEvents).values({ brandId, name: "Aloha", month: "2026-06", client: "Aloha", eventType: "festival", usageRights: "public" }).returning();
  const base = { brandId, storageUrl: "r2://x", source: "uploaded" as const };
  const day = (n: number) => new Date(Date.UTC(2026, 10, n));
  const cap = (d: string) => new Date(`${d}T12:00:00Z`);
  await db.insert(schema.assets).values([
    { ...base, kind: "image", label: "Pouring", description: "A bartender pours a drink", tags: ["Bloomingdale's", "2026-05", "pouring", "crowd"], eventId: bloom, usabilityStatus: "usable_marketing", usabilityScore: 5, orientation: "vertical", captureSource: "pro_camera", capturedAt: cap("2026-05-16"), pickedAt: day(9), createdAt: day(1) },
    { ...base, kind: "image", label: "Crowd", description: "People queue at the booth", tags: ["Bloomingdale's", "2026-05", "crowd"], eventId: bloom, usabilityStatus: "usable_internal", usabilityScore: 3, orientation: "horizontal", captureSource: "iphone", capturedAt: cap("2026-05-17"), createdAt: day(2) },
    { ...base, kind: "video", label: "Walkaround", description: "Walkaround of the stand", tags: ["Aloha", "2026-06", "booth"], eventId: aloha, usabilityStatus: "usable_marketing", usabilityScore: 4, orientation: "vertical", captureSource: "iphone", capturedAt: cap("2026-06-08"), createdAt: day(3) },
    { ...base, kind: "video", label: "Blurry", description: null, tags: ["Aloha", "2026-06"], eventId: aloha, usabilityStatus: "not_usable", usabilityScore: 1, orientation: "square", captureSource: "unknown", createdAt: day(4) },
    { ...base, kind: "image", label: "Chat upload", description: null, tags: ["100% pure_juice"], createdAt: day(5) },
    { ...base, kind: "logo", label: "Windandsea mark", tags: [], section: "brand_kit", createdAt: day(7) },
    { ...base, kind: "graphic", label: "Business card", tags: [], section: "brand_kit", createdAt: day(8) },
    { ...base, kind: "image", label: "Archived one", tags: ["crowd"], eventId: bloom, archived: true, createdAt: day(6) },
  ]);
});

describe("filters", () => {
  it("lists a brand's live assets newest first by default, with the event's facts on each", async () => {
    expect(await labels(q({}))).toEqual(["Business card", "Windandsea mark", "Chat upload", "Blurry", "Walkaround", "Crowd", "Pouring"]);
    expect(await countAssets(q({}))).toBe(7);
    const pouring = (await listPage(q({ search: "bartender" })))[0];
    expect(pouring).toMatchObject({ eventId: bloom, eventName: "Bloomingdale's", eventMonth: "2026-05", eventDate: "2026-05-16", client: "Bloomingdale's", eventType: "brand_activation", usageRights: "needs_client_ok", orientation: "vertical", captureSource: "pro_camera", section: "events" });
    expect(pouring.capturedAt).toEqual(new Date("2026-05-16T12:00:00Z"));
    expect(pouring.pickedAt).not.toBeNull();
    // An in-app upload has no event: the fields are there, null.
    const chat = (await listPage(q({ search: "chat" })))[0];
    expect(chat).toMatchObject({ eventId: null, eventName: null, eventMonth: null, client: null, eventType: null, usageRights: null, section: "events" });
  });

  it("filters by kind, including logo and graphic", async () => {
    expect(await labels(q({ kind: "video" }))).toEqual(["Blurry", "Walkaround"]);
    expect(await labels(q({ kind: "logo" }))).toEqual(["Windandsea mark"]);
    expect(await labels(q({ kind: "graphic" }))).toEqual(["Business card"]);
  });

  it("filters by event name, event id, month (any of the values given)", async () => {
    expect(await labels(q({ event: "Aloha" }))).toEqual(["Blurry", "Walkaround"]);
    expect(await labels(q({ eventId: bloom }))).toEqual(["Crowd", "Pouring"]);
    expect((await labels(q({ event: ["Aloha", "Bloomingdale's"] }))).length).toBe(4);
    expect(await labels(q({ month: "2026-05" }))).toEqual(["Crowd", "Pouring"]);
  });

  it("filters by client, event type, orientation, capture source and section", async () => {
    expect(await labels(q({ client: "Aloha" }))).toEqual(["Blurry", "Walkaround"]);
    expect(await labels(q({ eventType: "festival" }))).toEqual(["Blurry", "Walkaround"]);
    expect(await labels(q({ eventType: ["festival", "brand_activation"] }))).toHaveLength(4);
    expect(await labels(q({ orientation: "vertical" }))).toEqual(["Walkaround", "Pouring"]);
    expect(await labels(q({ orientation: ["square", "horizontal"] }))).toEqual(["Blurry", "Crowd"]);
    expect(await labels(q({ source: "iphone" }))).toEqual(["Walkaround", "Crowd"]);
    expect(await labels(q({ section: "brand_kit" }))).toEqual(["Business card", "Windandsea mark"]);
    expect(await labels(q({ section: "events" }))).toHaveLength(5);
  });

  it("filters by the event's usage rights, with 'unset' for no rights or no event", async () => {
    expect(await labels(q({ rights: "public" }))).toEqual(["Blurry", "Walkaround"]);
    expect(await labels(q({ rights: "needs_client_ok" }))).toEqual(["Crowd", "Pouring"]);
    expect(await labels(q({ rights: "internal_only" }))).toEqual([]);
    expect(await labels(q({ rights: "unset" }))).toEqual(["Business card", "Windandsea mark", "Chat upload"]);
    expect((await labels(q({ rights: ["unset", "public"] }))).length).toBe(5);
  });

  it("filters by picked and by capture day (inclusive both ends)", async () => {
    expect(await labels(q({ picked: "true" }))).toEqual(["Pouring"]);
    expect(await labels(q({ capturedFrom: "2026-05-17" }))).toEqual(["Walkaround", "Crowd"]);
    expect(await labels(q({ capturedTo: "2026-05-16" }))).toEqual(["Pouring"]);
    expect(await labels(q({ capturedFrom: "2026-05-16", capturedTo: "2026-05-17" }))).toEqual(["Crowd", "Pouring"]);
  });

  it("filters by tags: every tag given must be there", async () => {
    expect(await labels(q({ tag: "crowd" }))).toEqual(["Crowd", "Pouring"]);
    expect(await labels(q({ tag: ["crowd", "pouring"] }))).toEqual(["Pouring"]);
    expect(await labels(q({ tag: ["crowd", "booth"] }))).toEqual([]);
  });

  it("filters by usability, minimum score, and untagged", async () => {
    expect(await labels(q({ usability: "usable_marketing" }))).toEqual(["Walkaround", "Pouring"]);
    expect(await labels(q({ usability: ["usable_internal", "not_usable"] }))).toEqual(["Blurry", "Crowd"]);
    expect(await labels(q({ usability: "untagged" }))).toEqual(["Business card", "Windandsea mark", "Chat upload"]);
    expect(await labels(q({ minScore: "4" }))).toEqual(["Walkaround", "Pouring"]);
  });

  it("searches title, sentence, event, client and tags, and treats % and _ as plain characters", async () => {
    expect(await labels(q({ search: "bartender" }))).toEqual(["Pouring"]);
    expect(await labels(q({ search: "aloha" }))).toEqual(["Blurry", "Walkaround"]);
    expect(await labels(q({ search: "queue" }))).toEqual(["Crowd"]);
    expect(await labels(q({ search: "100%" }))).toEqual(["Chat upload"]);
    expect(await labels(q({ search: "%" }))).toEqual(["Chat upload"]);
    expect(await labels(q({ search: "pure_" }))).toEqual(["Chat upload"]);
    expect(escapeLike("a_b%c\\")).toBe("a\\_b\\%c\\\\");
  });

  it("shows archived ones when asked, and never another brand's", async () => {
    expect(await labels(q({ archived: "true" }))).toEqual(["Archived one"]);
    expect((await labels(q({ archived: "all" }))).length).toBe(8);
    const other = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Other", slug: "other", status: "active" }).returning();
    expect(await labels(q({ brandId: other[0].id }))).toEqual([]);
  });

  it("reads one asset with its event", async () => {
    const [row] = await listPage(q({ search: "Walkaround" }));
    expect(await getAssetRow(row.id, brandId)).toMatchObject({ label: "Walkaround", eventName: "Aloha", client: "Aloha" });
    expect(await getAssetRow(row.id, a.brandId)).toBeNull();
  });
});

describe("sort and paging", () => {
  it("sorts by score, by event, by capture time, and oldest first", async () => {
    expect((await labels(q({ sort: "score" }))).slice(0, 3)).toEqual(["Pouring", "Walkaround", "Crowd"]);
    expect(await labels(q({ sort: "oldest" }))).toEqual(["Pouring", "Crowd", "Walkaround", "Blurry", "Chat upload", "Windandsea mark", "Business card"]);
    expect((await labels(q({ sort: "event" })))[0]).toBe("Blurry"); // 2026-06 first, then 2026-05; no event last
    expect((await labels(q({ sort: "captured" }))).slice(0, 3)).toEqual(["Walkaround", "Crowd", "Pouring"]); // no capture time last
  });

  it("pages without gaps or repeats", async () => {
    const all = await labels(q({}));
    const pages = [await labels(q({ limit: "3", offset: "0" })), await labels(q({ limit: "3", offset: "3" })), await labels(q({ limit: "3", offset: "6" }))];
    expect(pages.flat()).toEqual(all);
  });

  it("rejects bad parameters", () => {
    for (const bad of [{ limit: "9999" }, { limit: "0" }, { month: "2026-5" }, { usability: "meh" }, { minScore: "6" }, { kind: "movie" }, { orientation: "tall" }, { source: "dslr" }, { section: "misc" }, { rights: "all" }, { eventType: "party" }, { eventId: "x" }, { capturedFrom: "May 1" }, { sort: "random" }]) {
      expect(listAssetsQuerySchema.safeParse({ brandId, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(listAssetsQuerySchema.safeParse({ brandId, kind: "logo", rights: "unset", sort: "captured" }).success).toBe(true);
  });

  it("reads repeated and single query parameters", () => {
    const p = new URLSearchParams("brandId=x&tag=a&tag=b&event=Aloha&usability=&client=A&client=B&limit=5&limit=7");
    expect(queryObject(p)).toEqual({ brandId: "x", tag: ["a", "b"], event: ["Aloha"], usability: [], client: ["A", "B"], limit: "7" });
  });
});

describe("facets", () => {
  const val = (rows: Array<{ value: string; count: number }>) => Object.fromEntries(rows.map((r) => [r.value, r.count]));

  it("counts every facet of the whole library", async () => {
    const f = await facetCounts(q({}));
    expect(val(f.kinds)).toEqual({ image: 3, video: 2, logo: 1, graphic: 1 });
    expect(f.events.map((e) => `${e.month} ${e.name} ${e.count}`)).toEqual(["2026-06 Aloha 2", "2026-05 Bloomingdale's 2"]);
    expect(f.events[0]).toMatchObject({ id: aloha, client: "Aloha", eventType: "festival", usageRights: "public" });
    expect(val(f.clients)).toEqual({ Aloha: 2, "Bloomingdale's": 2 });
    expect(val(f.eventTypes)).toEqual({ festival: 2, brand_activation: 2 });
    expect(val(f.orientations)).toEqual({ vertical: 2, horizontal: 1, square: 1 });
    expect(val(f.sources)).toEqual({ pro_camera: 1, iphone: 2, unknown: 1 });
    expect(f.finished).toBe(0); // the row is always there, even at 0
    expect(val(f.rights)).toEqual({ public: 2, needs_client_ok: 2, unset: 3 });
    expect(val(f.usability)).toMatchObject({ untagged: 3, usable_marketing: 2 });
    expect(f.picked).toBe(1);
  });

  it("counts each facet under the other filters, ignoring its own", async () => {
    const f = await facetCounts(q({ event: "Aloha", tag: "booth", eventType: "festival" }));
    expect(f.kinds).toEqual([{ value: "video", count: 1 }]); // kind ignores only its own filter: walkaround alone
    expect(f.events).toEqual([expect.objectContaining({ name: "Aloha", count: 1 })]); // event ignores event, keeps tag=booth
    expect(val(f.tags)).toMatchObject({ Aloha: 2, "2026-06": 2, booth: 1 }); // tag ignores tag, keeps event=Aloha
    expect(val(f.eventTypes)).toEqual({ festival: 1 }); // type ignores type
    expect(f.picked).toBe(0);
  });
});

describe("facets while filtering", () => {
  const val = (rows: Array<{ value: string; count: number }>) => Object.fromEntries(rows.map((r) => [r.value, r.count]));

  it("a group's own filter is ignored in its counts, the other filters are kept", async () => {
    const f = await facetCounts(q({ source: "iphone" }));
    expect(val(f.sources)).toEqual({ pro_camera: 1, iphone: 2, unknown: 1 }); // siblings of the ticked option still show what they would give
    expect(val(f.orientations)).toEqual({ horizontal: 1, vertical: 1 }); // narrowed by source=iphone
    expect(val(f.kinds)).toEqual({ image: 1, video: 1 });
    const both = await facetCounts(q({ source: "iphone", orientation: "vertical" }));
    expect(val(both.sources)).toEqual({ pro_camera: 1, iphone: 1 }); // orientation=vertical kept, source ignored: Pouring (pro) and Walkaround (iphone)
    expect(val(both.orientations)).toEqual({ horizontal: 1, vertical: 1 }); // source=iphone kept, orientation ignored
  });

  it("returns what exists in the unfiltered library, whatever is ticked", async () => {
    const whole = await facetCounts(q({}));
    const f = await facetCounts(q({ source: "iphone", orientation: "vertical", eventType: "festival" }));
    expect(val(f.available.orientations)).toEqual({ vertical: 2, horizontal: 1, square: 1 });
    expect(val(f.available.sources)).toEqual({ pro_camera: 1, iphone: 2, unknown: 1 });
    expect(val(f.available.kinds)).toEqual(val(whole.kinds));
    expect(f.available.events.map((e) => e.name).sort()).toEqual(["Aloha", "Bloomingdale's"]);
    expect(val(f.available.clients)).toEqual({ Aloha: 2, "Bloomingdale's": 2 });
    // Options the filters rule out have no count now but are still in `available`.
    expect(val(f.eventTypes)).toEqual({ festival: 1 });
    expect(Object.keys(val(f.available.eventTypes)).sort()).toEqual(["brand_activation", "festival"]);
  });

  it("unfiltered, available is the same lists; a search or a picked filter still leaves the library whole", async () => {
    const whole = await facetCounts(q({}));
    expect(whole.available.kinds).toEqual(whole.kinds);
    expect(whole.available.events).toEqual(whole.events);
    expect(whole.available.sources).toEqual(whole.sources);
    const f = await facetCounts(q({ search: "bartender", picked: "true" }));
    expect(val(f.available.kinds)).toEqual(val(whole.kinds));
    expect(val(f.kinds)).toEqual({ image: 1 });
  });

  it("the month filter is ignored by the event group's counts", async () => {
    const f = await facetCounts(q({ month: "2026-05" }));
    expect(f.events.map((e) => e.name).sort()).toEqual(["Aloha", "Bloomingdale's"]);
  });

  it("the Tags group: counts ignore the tag filter, available keeps the whole list", async () => {
    const { vocabularyFor } = await import("../tag-vocabulary");
    const vocab = vocabularyFor("windandsea");
    const f = await facetCounts(q({ tag: "booth", source: "pro_camera" }), vocab);
    expect(f.tags).toEqual([]); // no pro-camera asset has a list tag
    expect(f.available.tagGroups).toEqual([{ group: "place", tags: [{ value: "booth", count: 1 }] }]);
  });
});

describe("needs review", () => {
  let rb: string;
  const rq = (params: Record<string, string | string[]> = {}) => listAssetsQuerySchema.parse({ brandId: rb, ...params });
  const names = async (query: ListAssetsQuery) => (await listPage(query)).map((r) => r.label).sort();

  beforeAll(async () => {
    [{ id: rb }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Review", slug: "review", status: "active" }).returning();
    const base = { brandId: rb, storageUrl: "r2://x", source: "uploaded" as const };
    await db.insert(schema.assets).values([
      { ...base, kind: "image", label: "Tagged", tags: ["a"], describeStatus: "done", aiJson: { aiTags: ["a"] } as never },
      { ...base, kind: "image", label: "Failed", describeStatus: "failed", describeError: "x" },
      { ...base, kind: "image", label: "Done no tags", describeStatus: "done", aiJson: { aiTags: [] } as never },
      { ...base, kind: "image", label: "Legacy done", describeStatus: "done", aiJson: null },
      { ...base, kind: "image", label: "Tagging", describeStatus: "pending" },
      { ...base, kind: "logo", label: "Logo", describeStatus: null, section: "brand_kit" },
      { ...base, kind: "image", label: "Instagram post", source: "imported_from_post", describeStatus: null },
    ]);
  });

  it("leaves failed and no-tag assets out by default, and keeps logos, pending and legacy ones (posted ones have their own filter)", async () => {
    expect(await names(rq())).toEqual(["Legacy done", "Logo", "Tagged", "Tagging"]);
    expect(await countAssets(rq())).toBe(4);
    expect(await names(rq({ posted: "1" }))).toEqual(["Instagram post"]);
  });

  it("needsTagging (1 or true) shows only the ones that need review", async () => {
    expect(await names(rq({ needsTagging: "1" }))).toEqual(["Done no tags", "Failed"]);
    expect(await names(rq({ needsTagging: "true" }))).toEqual(["Done no tags", "Failed"]);
    expect(await countAssets(rq({ needsTagging: "1" }))).toBe(2);
  });

  it("the facets carry the count, and the other counts match what is shown", async () => {
    const f = await facetCounts(rq());
    expect(f.needsTagging).toBe(2);
    expect(f.kinds.reduce((n, k) => n + k.count, 0)).toBe(4);
    const only = await facetCounts(rq({ needsTagging: "1" }));
    expect(only.needsTagging).toBe(2);
    expect(only.kinds.reduce((n, k) => n + k.count, 0)).toBe(2);
    expect((await facetCounts(q({}))).needsTagging).toBe(0);
  });
});

describe("finished and posted", () => {
  let pb: string;
  const pq = (params: Record<string, string | string[]> = {}) => listAssetsQuerySchema.parse({ brandId: pb, ...params });
  const names = async (query: ListAssetsQuery) => (await listPage(query)).map((r) => r.label).sort();

  beforeAll(async () => {
    [{ id: pb }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Posted", slug: "posted", status: "active" }).returning();
    const base = { brandId: pb, storageUrl: "r2://x", source: "uploaded" as const };
    await db.insert(schema.assets).values([
      { ...base, kind: "video", label: "Raw clip" },
      { ...base, kind: "logo", label: "Logo", section: "brand_kit" },
      { ...base, kind: "video", label: "Finished cut", section: "finished_edits" },
      { ...base, kind: "video", label: "Post", source: "imported_from_post", storageUrl: "https://instagram.com/p/1" },
      // Should never happen, but if a synced post ever carries the finished section it is still Posted.
      { ...base, kind: "video", label: "Post marked finished", source: "imported_from_post", section: "finished_edits", storageUrl: "https://instagram.com/p/2" },
    ]);
  });

  it("the default view is neither finished nor posted", async () => {
    expect(await names(pq())).toEqual(["Logo", "Raw clip"]);
    expect(await countAssets(pq())).toBe(2);
    expect((await facetCounts(pq())).kinds.reduce((n, k) => n + k.count, 0)).toBe(2);
  });

  it("posted=1 shows only posted assets", async () => {
    expect(await names(pq({ posted: "1" }))).toEqual(["Post", "Post marked finished"]);
    expect(await countAssets(pq({ posted: "true" }))).toBe(2);
  });

  it("finished=1 shows only finished ones, never a posted asset even in section finished_edits", async () => {
    expect(await names(pq({ finished: "1" }))).toEqual(["Finished cut"]);
  });

  it("both ticked shows finished or posted", async () => {
    expect(await names(pq({ finished: "1", posted: "1" }))).toEqual(["Finished cut", "Post", "Post marked finished"]);
    expect(await countAssets(pq({ finished: "1", posted: "1" }))).toBe(3);
  });

  it("the facets carry both counts, 0 included, under the other filters", async () => {
    const f = await facetCounts(pq());
    expect(f).toMatchObject({ finished: 1, posted: 2 });
    expect(await facetCounts(pq({ posted: "1" }))).toMatchObject({ finished: 1, posted: 2 });
    expect(await facetCounts(pq({ kind: "logo" }))).toMatchObject({ finished: 0, posted: 0 });
    expect((await facetCounts(q({}))).posted).toBe(0);
  });
});

describe("tag facets from the brand's fixed list", () => {
  it("count only list tags, grouped in the list's order; event names, months and other words are left out", async () => {
    const { vocabularyFor } = await import("../tag-vocabulary");
    const vocab = vocabularyFor("windandsea");
    const f = await facetCounts(q({}), vocab);
    const values = f.tags.map((t) => t.value);
    expect(values).toEqual(["booth"]); // the only seeded tag that is on the list (pouring and crowd are not)
    for (const stray of ["Bloomingdale's", "2026-05", "Aloha", "2026-06", "100% pure_juice", "crowd"]) expect(values).not.toContain(stray);
    expect(f.tags.find((t) => t.value === "booth")?.count).toBe(1);
    expect(f.tagGroups.map((g) => g.group)).toEqual(Object.keys(vocab.groups).filter((g) => f.tagGroups.some((x) => x.group === g)));
    expect(f.tagGroups.every((g) => g.tags.length > 0 && g.tags.every((t) => t.count > 0 && vocab.has(t.value)))).toBe(true);
    expect(f.tagGroups).toEqual([{ group: "place", tags: [{ value: "booth", count: 1 }] }]);
  });
  it("without a list the facet is unchanged (no groups)", async () => {
    const f = await facetCounts(q({}));
    expect(f.tags.map((t) => t.value)).toContain("Bloomingdale's");
    expect(f.tagGroups).toEqual([]);
  });
});
