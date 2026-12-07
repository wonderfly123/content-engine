/**
 * Scheduling a picture piece (carousel or single image) from R2 (lib/reels/schedule-cloud.ts): one image asset and
 * one draft_assets slot per slide, a draft in the picture's format, and no cover or trial. In-memory database.
 */
import { asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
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

import { scheduleUploadedCut, unscheduleUploadedCut } from "@/lib/reels/schedule-cloud";
import type { SlideFile } from "@/lib/reels/stores/types";

let db: TestDb;
let a: Seeded;
let ref: string;
const scopeOf = (s: Seeded) => ({ workspaceId: s.workspaceId, brandId: s.brandId, slug: s.slug });
const LATER = new Date(Date.now() + 3 * 60 * 60 * 1000);
const approve = { caption: "Swipe", when: LATER };
const slideAt = (i: number): SlideFile => ({ file: `slide-0${i + 1}.jpg`, key: `ws/w/pieces/p/slide-0${i + 1}.jpg`, sizeBytes: 1000, mediaId: null, width: 1080, height: 1350 });

/** Turns the seeded row into a picture piece in Final review. */
async function makePiece(kind: "carousel" | "image" | undefined, count: number, stage = "final_review") {
  const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
  const slides = Array.from({ length: count }, (_, i) => slideAt(i));
  const cut = { ...row.cut, stage, seconds: 0, mode: "music", kind, slides, thumb: { key: "ws/w/pieces/p/thumb.jpg", mediaId: null }, preview: slides[0]?.key, final: slides[0]?.key } as typeof row.cut;
  await db.update(schema.reelCuts).set({ cut }).where(eq(schema.reelCuts.id, ref));
}
type Counted = typeof schema.posts | typeof schema.assets | typeof schema.drafts | typeof schema.draftAssets;
const TABLES = { posts: schema.posts, assets: schema.assets, drafts: schema.drafts, draftAssets: schema.draftAssets } as const;
let base: Record<keyof typeof TABLES, number>;
const rowsIn = async (table: Counted) => (await db.select().from(table)).length;
/** How many rows a table gained since the test began (the seeded workspace has some of its own). */
const gained = async (name: keyof typeof TABLES) => (await rowsIn(TABLES[name])) - base[name];

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  ref = await seedReelCut(db, a, "Alpha");
  base = { posts: await rowsIn(schema.posts), assets: await rowsIn(schema.assets), drafts: await rowsIn(schema.drafts), draftAssets: await rowsIn(schema.draftAssets) };
  vi.clearAllMocks();
});

describe("scheduleUploadedCut for a picture piece", () => {
  it("schedules a 3-slide carousel: an image asset per slide, slots in order, a carousel draft, no cover or trial", async () => {
    await makePiece("carousel", 3);
    const view = await scheduleUploadedCut(scopeOf(a), ref, approve);
    expect(view).toMatchObject({ stage: "scheduled", caption: "Swipe", scheduledFor: LATER.toISOString(), kind: "carousel" });
    expect(view.coverAt).toBe(1); // untouched seed value: scheduling does not set a cover
    expect(view.trial).toBeUndefined();

    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, view.postId!));
    expect(post).toMatchObject({ id: view.postId, status: "queued", brandId: a.brandId, scheduledFor: LATER });
    const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, post.draftId));
    expect(draft).toMatchObject({ format: "carousel", caption: "Swipe", status: "scheduled" });
    expect(draft.metaJson).toEqual({ title: "alpha-job · Alpha uploaded cut", reelCutId: ref, version: 1, slideCount: 3 });
    const [brief] = await db.select().from(schema.briefs).where(eq(schema.briefs.id, draft.briefId));
    expect(brief.format).toBe("carousel");

    const links = await db.select().from(schema.draftAssets).where(eq(schema.draftAssets.draftId, draft.id)).orderBy(asc(schema.draftAssets.slotIndex));
    expect(links.map((l) => [l.slotIndex, l.role])).toEqual([[0, "primary"], [1, "primary"], [2, "primary"]]);
    const rows = await Promise.all(links.map(async (l) => (await db.select().from(schema.assets).where(eq(schema.assets.id, l.assetId)))[0]));
    expect(rows.map((r) => r.storageUrl)).toEqual([0, 1, 2].map((i) => `r2://${slideAt(i).key}`));
    expect(rows.map((r) => r.label)).toEqual(["alpha-job · Alpha uploaded cut - slide 01", "alpha-job · Alpha uploaded cut - slide 02", "alpha-job · Alpha uploaded cut - slide 03"]);
    expect(rows[0]).toMatchObject({ kind: "image", mimeType: "image/jpeg", width: 1080, height: 1350, durationSec: null, sizeBytes: null, source: "uploaded", section: "finished_edits", thumbnailUrl: "r2://ws/w/pieces/p/thumb.jpg" });
    expect(rows[0].tags).toEqual(["finished-cut", "uploaded-cut", "carousel"]);
    expect(rows[1].thumbnailUrl).toBeNull();
  });

  it("posts a slide's copy with its text when it has one, and the clean picture otherwise", async () => {
    await makePiece("carousel", 2);
    const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
    const slides = row.cut.slides!.map((s, i) => (i === 1 ? { ...s, burned: { key: "ws/w/pieces/p/text-slide-02.jpg", sizeBytes: 9, mediaId: null, text: { text: "Hi", x: 50, y: 15, size: 7, width: 88, color: "white" } } } : s));
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, slides } }).where(eq(schema.reelCuts.id, ref));
    const view = await scheduleUploadedCut(scopeOf(a), ref, approve);
    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, view.postId!));
    const links = await db.select().from(schema.draftAssets).where(eq(schema.draftAssets.draftId, post.draftId)).orderBy(asc(schema.draftAssets.slotIndex));
    const rows = await Promise.all(links.map(async (l) => (await db.select().from(schema.assets).where(eq(schema.assets.id, l.assetId)))[0]));
    expect(rows.map((r) => r.storageUrl)).toEqual([`r2://${slideAt(0).key}`, "r2://ws/w/pieces/p/text-slide-02.jpg"]);
  });

  it("schedules a single picture as an image post", async () => {
    await makePiece("image", 1);
    const view = await scheduleUploadedCut(scopeOf(a), ref, approve);
    expect(view.stage).toBe("scheduled");
    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, view.postId!));
    const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, post.draftId));
    expect(draft).toMatchObject({ format: "image" });
    expect(draft.metaJson).toMatchObject({ slideCount: 1 });
    const [link] = await db.select().from(schema.draftAssets).where(eq(schema.draftAssets.draftId, draft.id));
    const [asset] = await db.select().from(schema.assets).where(eq(schema.assets.id, link.assetId));
    expect(asset).toMatchObject({ kind: "image", storageUrl: `r2://${slideAt(0).key}` });
    expect(asset.tags).toEqual(["finished-cut", "uploaded-cut", "picture-post"]);
    expect(await gained("draftAssets")).toBe(1);
  });

  it.each([
    ["a carousel with one slide", "carousel", 1, "final_review", /2 to 10 pictures/],
    ["a carousel with eleven slides", "carousel", 11, "final_review", /2 to 10 pictures/],
    ["an image with two slides", "image", 2, "final_review", /exactly one picture/],
    ["no slides", "carousel", 0, "final_review", /no pictures/],
    ["a piece not in Final review", "carousel", 3, "cut_review", /not ready for final approval/],
  ] as const)("refuses %s and writes nothing", async (_name, kind, count, stage, message) => {
    await makePiece(kind, count, stage);
    await expect(scheduleUploadedCut(scopeOf(a), ref, approve)).rejects.toThrow(message);
    expect(await gained("assets")).toBe(0);
    expect(await gained("drafts")).toBe(0);
    expect(await gained("draftAssets")).toBe(0);
    expect(await gained("posts")).toBe(0);
    const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
    expect(row.cut.stage).toBe(stage);
  });

  it("refuses a brand without a connected Instagram account and writes nothing", async () => {
    await makePiece("carousel", 3);
    await db.update(schema.channelConnections).set({ status: "expired" }).where(eq(schema.channelConnections.brandId, a.brandId));
    await expect(scheduleUploadedCut(scopeOf(a), ref, approve)).rejects.toThrow(/no connected Instagram/);
    expect(await gained("assets")).toBe(0);
    expect(await gained("posts")).toBe(0);
  });

  it("Unschedule returns it to Final review and keeps the image assets, like the video asset", async () => {
    await makePiece("carousel", 3);
    await scheduleUploadedCut(scopeOf(a), ref, approve);
    const back = await unscheduleUploadedCut(scopeOf(a), ref);
    expect(back.stage).toBe("final_review");
    expect(back.postId).toBeUndefined();
    expect(await gained("posts")).toBe(0);
    expect(await gained("assets")).toBe(3);
    // And it can be scheduled again.
    expect((await scheduleUploadedCut(scopeOf(a), ref, approve)).stage).toBe("scheduled");
  });
});
