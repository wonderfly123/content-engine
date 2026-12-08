/**
 * Scheduling a video from R2 with each "where it goes" choice (lib/reels/schedule-cloud.ts): what the draft, the
 * cut and the refusals look like. In-memory database.
 */
import { eq, sql } from "drizzle-orm";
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

import { CloudScheduleError, scheduleUploadedCut } from "@/lib/reels/schedule-cloud";
import type { ReelMode } from "@/lib/reels/placement";

let db: TestDb;
let a: Seeded;
let ref: string;
const scopeOf = (s: Seeded) => ({ workspaceId: s.workspaceId, brandId: s.brandId, slug: s.slug });
const LATER = new Date(Date.now() + 3 * 60 * 60 * 1000);

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  ref = await seedReelCut(db, a, "Alpha", "final_review");
  vi.clearAllMocks();
});

async function draftOf(postId: string) {
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, post.draftId));
  const links = await db.select().from(schema.draftAssets).where(eq(schema.draftAssets.draftId, draft.id));
  return { post, draft, links };
}
const approve = (mode: ReelMode | undefined, extra: { caption?: string; coverAt?: number; collaborators?: string[] } = {}) =>
  scheduleUploadedCut(scopeOf(a), ref, { caption: "Hello", when: LATER, mode, coverAt: 1, ...extra });

describe("scheduleUploadedCut: where it goes", () => {
  it("Reels and grid: a Reel draft with no trial and no reelsOnly (as before)", async () => {
    const view = await approve("normal");
    const { draft } = await draftOf(view.postId!);
    expect(draft.format).toBe("reel");
    expect(draft.caption).toBe("Hello");
    expect(draft.metaJson).toMatchObject({ trialReel: null, coverAtMs: 1000 });
    expect(draft.metaJson).not.toHaveProperty("reelsOnly");
    expect(view).toMatchObject({ trial: null, placement: null, stage: "scheduled" });
  });

  it("Reels tab only: a Reel draft marked reelsOnly", async () => {
    const view = await approve("reels-only");
    const { draft } = await draftOf(view.postId!);
    expect(draft.format).toBe("reel");
    expect(draft.metaJson).toMatchObject({ trialReel: null, reelsOnly: true, coverAtMs: 1000 });
    expect(view).toMatchObject({ trial: null, placement: "reels-only" });
  });

  it("Trial Reel, graduate by hand: trialReel manual, not reelsOnly", async () => {
    const view = await approve("trial-manual");
    const { draft } = await draftOf(view.postId!);
    expect(draft.metaJson).toMatchObject({ trialReel: "manual", coverAtMs: 1000 });
    expect(draft.metaJson).not.toHaveProperty("reelsOnly");
    expect(view).toMatchObject({ trial: "manual", placement: null });
  });

  it("Trial Reel, graduate automatically: trialReel auto", async () => {
    const view = await approve("trial-auto");
    expect((await draftOf(view.postId!)).draft.metaJson).toMatchObject({ trialReel: "auto" });
    expect(view.trial).toBe("auto");
  });

  it("Story: a story draft with no caption, no cover and no trial; the cut keeps its old cover", async () => {
    const view = await approve("story", { caption: "", coverAt: undefined });
    const { draft, links } = await draftOf(view.postId!);
    expect(draft.format).toBe("story");
    expect(draft.caption).toBe("");
    expect(draft.metaJson).toMatchObject({ trialReel: null });
    expect(draft.metaJson).not.toHaveProperty("coverAtMs");
    expect(links.map((l) => l.role)).toEqual(["primary"]);
    const [brief] = await db.select().from(schema.briefs).where(eq(schema.briefs.id, draft.briefId));
    expect(brief.format).toBe("story");
    expect(view).toMatchObject({ placement: "story", trial: null, coverAt: 1, stage: "scheduled" });
  });

  it("Story: a caption sent anyway is not kept", async () => {
    const { draft } = await draftOf((await approve("story", { caption: "ignored" })).postId!);
    expect(draft.caption).toBe("");
  });

  it("Story: refused in plain words when the video is longer than 60 seconds, and nothing is made", async () => {
    const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, seconds: 95 } }).where(eq(schema.reelCuts.id, ref));
    const before = (await db.select().from(schema.posts)).length;
    await expect(approve("story")).rejects.toThrow(/at most 60 seconds/);
    await expect(approve("story")).rejects.toBeInstanceOf(CloudScheduleError);
    expect((await db.select().from(schema.posts)).length).toBe(before);
    // The same video is fine as a Reel.
    await expect(approve("reels-only")).resolves.toMatchObject({ stage: "scheduled" });
  });

  it("Story: refused when the file is over 100 MB", async () => {
    const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
    await db.update(schema.mediaObjects).set({ sizeBytes: 120 * 1024 * 1024 }).where(eq(schema.mediaObjects.id, row.cut.mediaId!));
    await expect(approve("story")).rejects.toThrow(/100 MB/);
  });

  it("collaborators: saved on the draft and the cut for a Reel; refused for a Story or a bad list, and nothing is made", async () => {
    const view = await approve("normal", { collaborators: ["@Alice", "bob"] });
    const { draft } = await draftOf(view.postId!);
    expect(draft.metaJson).toMatchObject({ collaborators: ["alice", "bob"] });
    expect(view.collaborators).toEqual(["alice", "bob"]);
  });

  it("collaborators: refused for a Story or a bad list before anything is made", async () => {
    const before = (await db.select().from(schema.posts)).length;
    await expect(approve("story", { collaborators: ["a"] })).rejects.toThrow(/Story can't have collaborators/);
    await expect(approve("normal", { collaborators: ["a", "b", "c", "d"] })).rejects.toThrow(/up to 3/);
    await expect(approve("normal", { collaborators: ["bad name"] })).rejects.toBeInstanceOf(CloudScheduleError);
    expect((await db.select().from(schema.posts)).length).toBe(before);
  });

  it("everything but a Story still needs a caption and a cover", async () => {
    await expect(approve("normal", { caption: "" })).rejects.toThrow(/caption is empty/);
    await expect(approve("reels-only", { coverAt: undefined })).rejects.toThrow(/cover frame/);
  });

  it("an unknown choice is refused", async () => {
    await expect(approve("everywhere" as ReelMode)).rejects.toThrow(/unknown mode/);
  });
});
