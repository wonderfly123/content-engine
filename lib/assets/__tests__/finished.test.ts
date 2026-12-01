/**
 * Finished vs raw against a real (in-memory) Postgres: filing a finished video once per cut, what it inherits from its
 * clips, "Needs review" like any video once its tagging failed (never a posted one), the library's default (raw only) and
 * finished=1, and the cloud approval hook (which queues tagging).
 */
import { eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedEditorJob, seedWorkspace, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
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

vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));

const describe_ = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("@/lib/media/describe", async () => ({ ...(await vi.importActual<typeof import("@/lib/media/describe")>("@/lib/media/describe")), requestDescribe: vi.fn(async (id: string) => void describe_.ids.push(id)) }));

import { approveLatestDone } from "@/lib/editor/jobs";
import { fileFinishedVideo, fileFinishedVideoSafe, inheritEvent, inheritTags, type FinishedVideoInput } from "../finished";
import { countAssets, facetCounts, listPage } from "../list";
import { listAssetsQuerySchema, type ListAssetsQuery } from "../types";

let db: TestDb;
let a: Seeded;
let brandId: string;
let ev1: string;
let ev2: string;
const ids: Record<string, string> = {};

const q = (params: Record<string, string | string[]> = {}): ListAssetsQuery => listAssetsQuerySchema.parse({ brandId, ...params });
const labels = async (query: ListAssetsQuery) => (await listPage(query)).map((r) => r.label).sort();
const input = (over: Partial<FinishedVideoInput> = {}): FinishedVideoInput => ({
  brandId, workspaceId: a.workspaceId, key: "local:job:cut", origin: "local", title: "Whole build", storageUrl: "https://blob/x.mp4", durationSec: 60, ...over,
});

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  [{ id: brandId }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Lib", slug: "lib", status: "active" }).returning();
  [{ id: ev1 }] = await db.insert(schema.assetEvents).values({ brandId, name: "Bloomingdale's", month: "2026-05" }).returning();
  [{ id: ev2 }] = await db.insert(schema.assetEvents).values({ brandId, name: "Aloha", month: "2026-06" }).returning();
  const base = { brandId, storageUrl: "r2://x", source: "uploaded" as const, kind: "video" as const };
  const rows = await db.insert(schema.assets).values([
    { ...base, label: "Clip A", tags: ["Bloomingdale's", "2026-05", "crowd", "serving"], eventId: ev1, sourcePath: "2026-05 Bloom/IMG_1.mov" },
    { ...base, label: "Clip B", tags: ["Bloomingdale's", "2026-05", "crowd"], eventId: ev1, sourcePath: "2026-05 Bloom/IMG_2.mov" },
    { ...base, label: "Clip C", tags: ["Aloha", "2026-06", "staff"], eventId: ev2, sourcePath: "2026-06 Aloha/IMG_3.mov" },
    // A raw clip whose tagging failed needs review (a finished video does too once its tagging fails, see below).
    { ...base, label: "Failed raw", tags: [], describeStatus: "failed" },
  ]).returning({ id: schema.assets.id, label: schema.assets.label });
  for (const r of rows) ids[r.label] = r.id;
});

describe("inheritance (pure)", () => {
  it("takes the event most clips share, null when mixed or unknown", () => {
    expect(inheritEvent([{ eventId: "e1" }, { eventId: "e1" }, { eventId: "e2" }])).toBe("e1");
    expect(inheritEvent([{ eventId: "e1" }, { eventId: "e2" }])).toBeNull();
    expect(inheritEvent([{ eventId: "e1" }, { eventId: null }, { eventId: null }])).toBeNull();
    expect(inheritEvent([])).toBeNull();
  });
  it("takes only fixed-list tags, commonest first, capped", () => {
    const vocab = { has: (t: string) => ["crowd", "serving", "staff", "a", "b"].includes(t) };
    expect(inheritTags([{ tags: ["Bloom", "2026-05", "crowd", "serving"] }, { tags: ["crowd", "staff"] }], vocab)).toEqual(["crowd", "serving", "staff"]);
    expect(inheritTags([{ tags: ["a", "b", "crowd"] }], vocab, 2)).toEqual(["a", "b"]);
  });
});

describe("fileFinishedVideo", () => {
  it("files a finished video with the event and fixed-list tags of its clips, and the link back", async () => {
    const r = await fileFinishedVideo(input({ sourceFileNames: ["IMG_1.mov", "IMG_2.mov", "IMG_3.mov", "missing.mov"], clipCount: 4 }));
    expect(r.created).toBe(true);
    const [row] = await db.select().from(schema.assets).where(eq(schema.assets.id, r.assetId));
    expect(row).toMatchObject({ kind: "video", section: "finished_edits", label: "Whole build", storageUrl: "https://blob/x.mp4", eventId: ev1, describeStatus: null, brandId });
    expect(row.tags).toEqual(["crowd", "serving", "staff"]); // no "finished-cut": the Finished badge says it
    // The inherited tags are recorded as the person's, so the tagging that follows keeps them.
    expect(row.aiJson).toMatchObject({ userTags: ["crowd", "serving", "staff"] });
    expect(row.aiJson).toMatchObject({ finishedFrom: { key: "local:job:cut", origin: "local", clipCount: 4 } });
    expect((row.aiJson as { finishedFrom: { sourceAssetIds: string[] } }).finishedFrom.sourceAssetIds.sort()).toEqual([ids["Clip A"], ids["Clip B"], ids["Clip C"]].sort());
  });

  it("is idempotent: the same cut twice is one asset, its file refreshed and a person's edits kept", async () => {
    await db.update(schema.assets).set({ label: "Renamed by a person" }).where(eq(schema.assets.sourcePath, "finished/local:job:cut"));
    const again = await fileFinishedVideo(input({ storageUrl: "https://blob/y.mp4" }));
    expect(again.created).toBe(false);
    const rows = await db.select().from(schema.assets).where(eq(schema.assets.sourcePath, "finished/local:job:cut"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: again.assetId, storageUrl: "https://blob/y.mp4", label: "Renamed by a person" });
    // Two calls at once still make one.
    const [x, y] = await Promise.all([fileFinishedVideo(input({ key: "local:race:1" })), fileFinishedVideo(input({ key: "local:race:1" }))]);
    expect(x.assetId).toBe(y.assetId);
  });

  it("leaves the event null when the clips are mixed or unknown, and never matches another brand's clips", async () => {
    const mixed = await fileFinishedVideo(input({ key: "local:mixed", sourceAssetIds: [ids["Clip A"], ids["Clip C"]] }));
    expect((await db.select().from(schema.assets).where(eq(schema.assets.id, mixed.assetId)))[0].eventId).toBeNull();
    const none = await fileFinishedVideo(input({ key: "local:none" }));
    expect((await db.select().from(schema.assets).where(eq(schema.assets.id, none.assetId)))[0]).toMatchObject({ eventId: null, tags: [] });
    const [other] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Other", slug: "other", status: "active" }).returning();
    const foreign = await fileFinishedVideo(input({ brandId: other.id, key: "local:foreign", sourceAssetIds: [ids["Clip A"]], sourceFileNames: ["IMG_1.mov"] }));
    const row = (await db.select().from(schema.assets).where(eq(schema.assets.id, foreign.assetId)))[0];
    expect(row).toMatchObject({ eventId: null, brandId: other.id });
  });

  it("the safe wrapper swallows a failure", async () => {
    const out = await fileFinishedVideoSafe(input(), async () => { throw new Error("db down"); });
    expect(out).toBeNull();
  });
});

describe("library view", () => {
  it("leaves finished videos out by default and shows only them with finished=1", async () => {
    expect(await labels(q())).not.toContain("Renamed by a person");
    expect(await labels(q())).toContain("Clip A");
    const only = await labels(q({ finished: "1" }));
    expect(only).toContain("Renamed by a person");
    expect(only).not.toContain("Clip A");
    expect(await countAssets(q({ finished: "true" }))).toBe(only.length);
  });

  it("counts finished videos under the other filters, even at 0", async () => {
    const all = await facetCounts(q());
    expect(all.finished).toBe(4);
    expect((await facetCounts(q({ kind: "image" }))).finished).toBe(0);
    expect(all.needsTagging).toBe(1); // only the failed raw clip: filed finished videos are not tagged yet, not failed
    // With finished=1 the other counts are of finished videos only.
    expect((await facetCounts(q({ finished: "1" }))).kinds).toEqual([{ value: "video", count: 4 }]);
  });

  it("a finished video whose tagging failed is under Needs review like any clip; a posted one never is", async () => {
    const base = { brandId, storageUrl: "r2://x", source: "uploaded" as const, kind: "video" as const, describeStatus: "failed" as const };
    const added = await db.insert(schema.assets).values([
      { ...base, label: "Failed finished", section: "finished_edits", sourcePath: "finished/cloud:j:c" },
      { ...base, label: "Failed posted", section: "finished_edits", source: "imported_from_post" as const },
    ]).returning({ id: schema.assets.id });
    try {
      expect(await labels(q({ needsTagging: "1" }))).toEqual(["Failed finished", "Failed raw"]);
      expect(await labels(q({ finished: "1", needsTagging: "1" }))).toEqual(["Failed finished"]);
      expect((await facetCounts(q())).needsTagging).toBe(2);
    } finally {
      await db.delete(schema.assets).where(inArray(schema.assets.id, added.map((r) => r.id)));
    }
  });

  it("filters to given assets (a finished video's clips)", async () => {
    expect(await labels(q({ assetId: [ids["Clip A"], ids["Clip C"]] }))).toEqual(["Clip A", "Clip C"]);
  });
});

describe("cloud approval", () => {
  it("files the cut as a finished video when the job is approved, once, with its clips' media", async () => {
    const { editorJobId } = await seedEditorJob(db, a, "Cloud");
    await db.update(schema.editorJobs).set({ brandId }).where(eq(schema.editorJobs.id, editorJobId));
    const job = await approveLatestDone(a.conversationId);
    expect(job?.id).toBe(editorJobId);
    const rows = await db.select().from(schema.assets).where(eq(schema.assets.sourcePath, `finished/cloud:${editorJobId}:cut-1`));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ section: "finished_edits", kind: "video", label: "Cloud cut", brandId, describeStatus: null });
    expect(rows[0].storageUrl.startsWith("r2://")).toBe(true);
    // A newly filed cut is queued for tagging, once (after the response; here, soon after).
    const filedId = rows[0].id;
    await vi.waitFor(() => expect(describe_.ids).toEqual([filedId]));
    expect(await approveLatestDone(a.conversationId)).toBeNull(); // already approved: nothing filed twice
    expect(await db.select().from(schema.assets).where(eq(schema.assets.sourcePath, `finished/cloud:${editorJobId}:cut-1`))).toHaveLength(1);
  });
});
