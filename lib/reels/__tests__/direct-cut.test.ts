/**
 * The cut made for a post scheduled straight from a file (lib/reels/direct-cut.ts and direct-cut-row.ts): what the
 * row holds, that the app then matches and unschedules it, and which queued posts are still bare. In-memory
 * database; R2 is faked.
 */
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const r2 = vi.hoisted(() => ({ put: vi.fn(async () => ({ size: 5 })), copy: vi.fn(async () => undefined), head: vi.fn(async () => ({ size: 7, contentType: "video/mp4", etag: null })) }));
vi.mock("@/lib/storage/r2", async () => ({
  ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")),
  putObjectFile: r2.put,
  copyObject: r2.copy,
  headObject: r2.head,
}));

import { coverOfDraft, directCut, freeCutId, hostedVideoOf, linkFailureMessage, modeFromDraft, type DirectCutDetails } from "../direct-cut";
import { barePosts, createDirectCut, linkBarePost } from "../direct-cut-row";
import { unscheduleUploadedCut } from "../schedule-cloud";
import { listUploadedCuts } from "../stores/cloud";
import { toScheduledItems } from "@/lib/instagram/grid";

const WHEN = new Date(Date.now() + 3 * 60 * 60 * 1000);
const details = (over: Partial<DirectCutDetails> = {}): DirectCutDetails => ({ title: "Cold Plunge v2", seconds: 31.5, postId: "p1", when: WHEN, caption: " Hi ", mode: "normal", coverAt: 2, ...over });
const file = { cutId: "c", key: "k", mediaId: "m", now: new Date() };

describe("directCut", () => {
  it("is a scheduled, finished-video-only cut", () => {
    const cut = directCut(details({ collaborators: ["a"], userTags: ["b"] }), file);
    expect(cut).toMatchObject({ stage: "scheduled", postId: "p1", scheduledFor: WHEN.toISOString(), caption: "Hi", coverAt: 2, preview: "k", final: "k", mediaId: "m", trial: null, placement: null, collaborators: ["a"], userTags: ["b"] });
    expect(cut.clips).toBeUndefined();
    expect(cut.local).toBeUndefined();
  });

  it("keeps the mode, and no cover for a Story", () => {
    expect(directCut(details({ mode: "trial-auto" }), file).trial).toBe("auto");
    expect(directCut(details({ mode: "reels-only" }), file).placement).toBe("reels-only");
    const story = directCut(details({ mode: "story", coverAssetId: "x" }), file);
    expect(story.placement).toBe("story");
    expect(story.coverAt).toBeUndefined();
    expect(story.coverAssetId).toBeUndefined();
    expect(story).not.toHaveProperty("collaborators");
  });

  it("makes a free cut id from the title", () => {
    expect(freeCutId("Cold Plunge v2", new Set())).toBe("cold-plunge");
    expect(freeCutId("Cold Plunge", new Set(["cold-plunge", "cold-plunge-2"]))).toBe("cold-plunge-3");
    expect(freeCutId("!!!", new Set())).toBe("cut");
  });
});

describe("reading a post made earlier", () => {
  it("reads the mode back from the draft", () => {
    expect(modeFromDraft("story", null)).toBe("story");
    expect(modeFromDraft("reel", { trialReel: "manual" })).toBe("trial-manual");
    expect(modeFromDraft("reel", { trialReel: "auto" })).toBe("trial-auto");
    expect(modeFromDraft("reel", { trialReel: null, reelsOnly: true })).toBe("reels-only");
    expect(modeFromDraft("reel", { trialReel: null })).toBe("normal");
  });

  it("finds the cover frame or photo", () => {
    const cover = (notes: string | null, storageUrl = "https://x.public.blob.vercel-storage.com/c.jpg") => ({ id: "a1", storageUrl, notes });
    expect(coverOfDraft({ coverAtMs: 1500 }, null)).toEqual({ coverAt: 1.5 });
    expect(coverOfDraft(null, cover("frame at 3.250s of /v.mp4"))).toEqual({ coverAt: 3.25 });
    expect(coverOfDraft(null, cover("JPEG copy of library photo 00000000-0000-4000-8000-0000000000aa", "r2://k"))).toEqual({ coverAssetId: "00000000-0000-4000-8000-0000000000aa" });
    expect(coverOfDraft(null, cover(null, "r2://ws/w/library/p.jpg"))).toEqual({ coverAssetId: "a1" });
    expect(coverOfDraft(null, null)).toEqual({});
  });

  it("copies only from our own storage", () => {
    expect(hostedVideoOf("r2://ws/w1/reels/a.mp4", "W1")).toEqual({ kind: "r2", key: "ws/w1/reels/a.mp4" });
    expect(hostedVideoOf("r2://ws/other/reels/a.mp4", "w1")).toBeNull();
    expect(hostedVideoOf("https://s.public.blob.vercel-storage.com/a.mp4", "w1")?.kind).toBe("https");
    expect(hostedVideoOf("https://evil.test/a.mp4", "w1")).toBeNull();
  });

  it("names the post and the fix when linking fails", () => {
    const message = linkFailureMessage("post-1", "alpha", "down");
    expect(message).toContain("post post-1");
    expect(message).toContain("link-bare-posts.ts alpha --post post-1 --apply");
  });
});

describe("the row", () => {
  let db: TestDb;
  let a: Seeded;
  let video: string;
  const scope = () => ({ workspaceId: a.workspaceId, brandId: a.brandId, slug: a.slug, ownerId: a.user.userId });

  beforeEach(async () => {
    db = (await import("@/lib/db")).db as unknown as TestDb;
    const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
    await db.execute(sql.raw(`truncate table ${names} cascade`));
    a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
    await db.update(schema.posts).set({ status: "queued", scheduledFor: WHEN, publishedAt: null }).where(eq(schema.posts.id, a.postId));
    await db.update(schema.assets).set({ storageUrl: `r2://ws/${a.workspaceId}/library/v.mp4`, durationSec: 30 }).where(eq(schema.assets.id, a.assetId));
    video = join(mkdtempSync(join(tmpdir(), "direct-cut-")), "v.mp4");
    writeFileSync(video, "video");
    vi.clearAllMocks();
  });

  it("uploads under the cut key scheme, is matched to its post, and unschedules to Final review", async () => {
    const linked = await createDirectCut(scope(), details({ postId: a.postId }), { kind: "file", path: video });
    expect(linked).toMatchObject({ cutId: "cold-plunge", created: true });
    const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, linked.ref));
    expect(row).toMatchObject({ job: "direct-schedule", status: "ready", version: 1 });
    expect(row.cut.final).toMatch(new RegExp(`^ws/${a.workspaceId}/reels/${linked.ref}/v1-[0-9a-f-]+\\.mp4$`));
    expect(r2.put).toHaveBeenCalledWith(row.cut.final, video, "video/mp4");

    const cuts = await listUploadedCuts(scope());
    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, a.postId));
    const [item] = toScheduledItems([{ id: post.id, draftId: post.draftId, status: post.status, scheduledFor: post.scheduledFor.toISOString(), format: "reel" }], cuts);
    expect(item.cut).toMatchObject({ ref: linked.ref, final: "final", clips: false, cloudClips: false, cloudExtras: false, local: false });

    const view = await unscheduleUploadedCut(scope(), linked.ref);
    expect(view).toMatchObject({ stage: "final_review", clips: false });
    expect(view.postId).toBeUndefined();
  });

  it("does nothing the second time, and gives the next post of the same title its own id", async () => {
    const first = await createDirectCut(scope(), details({ postId: a.postId }), { kind: "file", path: video });
    expect(await createDirectCut(scope(), details({ postId: a.postId }), { kind: "file", path: video })).toEqual({ ...first, created: false });
    expect(r2.put).toHaveBeenCalledTimes(1);
    const [brief] = await db.insert(schema.briefs).values({ brandId: a.brandId, channel: "instagram", format: "reel", title: "Second" }).returning();
    const [draft] = await db.insert(schema.drafts).values({ briefId: brief.id, brandId: a.brandId, channel: "instagram", format: "reel" }).returning();
    const [post] = await db.insert(schema.posts).values({ draftId: draft.id, brandId: a.brandId, channel: "instagram", status: "queued", scheduledFor: WHEN }).returning();
    expect((await createDirectCut(scope(), details({ postId: post.id }), { kind: "file", path: video })).cutId).toBe("cold-plunge-2");
  });

  it("lists the queued posts with no cut and links one from its own video", async () => {
    await seedReelCut(db, a, "Alpha", "final_review");
    const [bare] = await barePosts(scope());
    if (!("details" in bare)) throw new Error("expected a linkable post");
    expect(bare.details).toMatchObject({ postId: a.postId, seconds: 30, mode: "normal", caption: "Alpha caption" });
    await linkBarePost(scope(), bare);
    expect(r2.copy).toHaveBeenCalledWith(`ws/${a.workspaceId}/library/v.mp4`, expect.stringContaining("/reels/"));
    expect(await barePosts(scope())).toEqual([]);
  });

  it("says why a picture post cannot be linked", async () => {
    await db.update(schema.assets).set({ kind: "image" }).where(eq(schema.assets.id, a.assetId));
    expect(await barePosts(scope())).toEqual([expect.objectContaining({ problem: expect.stringContaining("not a single video") })]);
  });
});
