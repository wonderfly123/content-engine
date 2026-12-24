/**
 * Changing a scheduled cut in place (lib/reels/schedule-edit.ts, PATCH /api/reels/schedule): the post, its draft and
 * the cut end up as unscheduling and scheduling again would leave them, and what cannot change is refused with nothing
 * written. Also PATCH /api/posts/[id], which moves the cut's time with the post. In-memory database.
 */
import { asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callRoute } from "@/app/api/__tests__/separation/call";
import { seedReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { current: null as unknown };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));

import { publishDuePosts } from "@/lib/pipelines/publish";
import type { Asset, Post, Publisher } from "@/lib/publishing";
import type { ReelMode } from "@/lib/reels/placement";
import { scheduleUploadedCut, unscheduleUploadedCut } from "@/lib/reels/schedule-cloud";
import * as edit from "@/lib/reels/schedule-edit";
import { STORY_FRAME } from "@/lib/reels/slide-frame";

const { editScheduledCut } = edit;
const HOUR = 60 * 60 * 1000;
const LATER = new Date(Date.now() + 3 * HOUR);
const MUCH_LATER = new Date(Date.now() + 72 * HOUR);

let db: TestDb;
let a: Seeded;
let ref: string;
const scope = () => ({ workspaceId: a.workspaceId, brandId: a.brandId, slug: a.slug });

/** The three records (and the brief and pictures) of the cut's post. */
async function records() {
  const [{ cut }] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, cut.postId!));
  const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, post.draftId));
  const [brief] = await db.select().from(schema.briefs).where(eq(schema.briefs.id, draft.briefId));
  const links = await db.select().from(schema.draftAssets).where(eq(schema.draftAssets.draftId, draft.id)).orderBy(asc(schema.draftAssets.slotIndex));
  return { cut, post, draft, brief, links };
}
/** What must be the same after an edit and after a fresh schedule: everything but ids and save times. */
async function comparable() {
  const { cut, post, draft, brief, links } = await records();
  const { postId: _post, updatedAt: _updated, ...cutRest } = cut;
  return {
    cut: cutRest,
    post: { status: post.status, when: post.scheduledFor.toISOString() },
    draft: { format: draft.format, caption: draft.caption, status: draft.status, meta: draft.metaJson },
    brief: { format: brief.format, date: brief.targetPublishDate },
    links: links.map((l) => [l.slotIndex, l.role]),
  };
}
type Schedule = Parameters<typeof scheduleUploadedCut>[2];
const first: Schedule = { caption: "Hello", when: LATER, mode: "normal", coverAt: 1 };
const schedule = (over: Partial<Schedule> = {}) => scheduleUploadedCut(scope(), ref, { ...first, ...over });

async function setCut(extra: Record<string, unknown>) {
  const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
  await db.update(schema.reelCuts).set({ cut: { ...row.cut, ...extra } as typeof row.cut }).where(eq(schema.reelCuts.id, ref));
}
const setPost = async (over: Partial<typeof schema.posts.$inferInsert>) => db.update(schema.posts).set(over).where(eq(schema.posts.id, (await records()).post.id));
const slide = (i: number, height = 1350) => ({ file: `slide-0${i}.jpg`, key: `ws/w/pieces/p/slide-0${i}.jpg`, sizeBytes: 1000, mediaId: null, width: 1080, height });
const carousel = () => setCut({ kind: "carousel", seconds: 0, slides: [slide(1), slide(2)] });
const photoStory = () => setCut({ kind: "image", seconds: 0, slides: [slide(1, 1920)], postFrame: { ...STORY_FRAME } });
async function libraryPhoto(): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(schema.assets).values({ id, brandId: a.brandId, kind: "image", label: "Photo", storageUrl: `r2://ws/${a.workspaceId}/library/${id}/photo.jpg`, mimeType: "image/jpeg", sizeBytes: 2_000_000 });
  return id;
}
/** The cover picture lib/reels/schedule.ts uploads for a cut scheduled from a local file. */
async function uploadedCover() {
  const { draft } = await records();
  const [cover] = await db.insert(schema.assets).values({ brandId: a.brandId, kind: "image", label: "cover", storageUrl: "https://blob.example/cover.jpg", mimeType: "image/jpeg" }).returning();
  await db.insert(schema.draftAssets).values({ draftId: draft.id, assetId: cover.id, slotIndex: 1, role: "cover" });
  const { coverAtMs: _ms, ...meta } = draft.metaJson;
  await db.update(schema.drafts).set({ metaJson: meta }).where(eq(schema.drafts.id, draft.id));
}
/** Refused with this sentence, and no record changed. */
async function refused(change: edit.EditScheduledInput, message: string | RegExp) {
  const before = await records();
  await expect(editScheduledCut(scope(), ref, change)).rejects.toThrow(message);
  expect(await records()).toEqual(before);
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  ref = await seedReelCut(db, a, "Alpha", "final_review");
  state.current = a.user;
});

describe("each field, on the post, the draft and the cut", () => {
  it("caption", async () => {
    await schedule();
    const view = await editScheduledCut(scope(), ref, { caption: "  New words " });
    const r = await records();
    expect([view.caption, r.cut.caption, r.draft.caption]).toEqual(["New words", "New words", "New words"]);
    expect(r.post.scheduledFor).toEqual(LATER);
  });

  it("time", async () => {
    await schedule();
    const { post } = await records();
    const view = await editScheduledCut(scope(), ref, { when: MUCH_LATER });
    const r = await records();
    expect(view).toMatchObject({ stage: "scheduled", scheduledFor: MUCH_LATER.toISOString(), postId: post.id });
    expect(r.cut.scheduledFor).toBe(MUCH_LATER.toISOString());
    expect(r.post).toMatchObject({ id: post.id, status: "queued", scheduledFor: MUCH_LATER });
    expect(r.brief.targetPublishDate).toBe(MUCH_LATER.toISOString().slice(0, 10));
  });

  it("collaborators and tagged people: set, then cleared with an empty list", async () => {
    await schedule();
    await editScheduledCut(scope(), ref, { collaborators: ["@Alice", "bob"], userTags: ["@Carol"] });
    let r = await records();
    expect(r.cut).toMatchObject({ collaborators: ["alice", "bob"], userTags: ["carol"] });
    expect(r.draft.metaJson).toMatchObject({ collaborators: ["alice", "bob"], userTags: ["carol"], coverAtMs: 1000, trialReel: null });
    await editScheduledCut(scope(), ref, { collaborators: [], userTags: [] });
    r = await records();
    for (const name of ["collaborators", "userTags"]) {
      expect(r.cut).not.toHaveProperty(name);
      expect(r.draft.metaJson).not.toHaveProperty(name);
    }
  });

  it("cover frame", async () => {
    await schedule();
    const view = await editScheduledCut(scope(), ref, { coverAt: 4.5 });
    const r = await records();
    expect([view.coverAt, r.cut.coverAt, r.draft.metaJson.coverAtMs]).toEqual([4.5, 4.5, 4500]);
  });

  it("only the fields sent change", async () => {
    await schedule({ mode: "trial-auto", collaborators: ["alice"], userTags: ["carol"] });
    const before = await comparable();
    await editScheduledCut(scope(), ref, { caption: "New" });
    expect(await comparable()).toEqual({ ...before, cut: { ...before.cut, caption: "New" }, draft: { ...before.draft, caption: "New" } });
  });
});

describe("the same records as unscheduling and scheduling again", () => {
  const modes: ReelMode[] = ["normal", "reels-only", "trial-manual", "trial-auto", "story"];
  it.each(modes.flatMap((from) => modes.filter((to) => to !== from).map((to) => [from, to] as const)))("%s to %s", async (from, to) => {
    const start = { mode: from, userTags: ["carol"], ...(from === "story" ? {} : { collaborators: ["alice"] }) };
    // A Story takes no collaborators; every Reel, a trial one too, keeps the ones it has.
    const kept = from === "story" || to === "story" ? [] : ["alice"];
    await schedule(start);
    await unscheduleUploadedCut(scope(), ref);
    await schedule({ ...start, mode: to, collaborators: kept });
    const fresh = await comparable();
    await unscheduleUploadedCut(scope(), ref);
    await schedule(start);
    await editScheduledCut(scope(), ref, { mode: to });
    expect(await comparable()).toEqual(fresh);
  });

  it("every field at once", async () => {
    const all = { caption: "New", when: MUCH_LATER, mode: "trial-manual" as const, coverAt: 3, collaborators: ["dan"], userTags: ["erin"] };
    await schedule(all);
    const fresh = await comparable();
    await unscheduleUploadedCut(scope(), ref);
    await schedule();
    await editScheduledCut(scope(), ref, all);
    expect(await comparable()).toEqual(fresh);
  });

  it("a carousel's caption, time, collaborators and tags", async () => {
    await carousel();
    const all = { caption: "New", when: MUCH_LATER, collaborators: ["dan"], userTags: ["erin"] };
    await schedule({ ...all, mode: undefined });
    const fresh = await comparable();
    await unscheduleUploadedCut(scope(), ref);
    await schedule({ mode: undefined });
    await editScheduledCut(scope(), ref, { ...all, mode: "normal" });
    expect(await comparable()).toEqual(fresh);
  });
});

describe("covers that are pictures of their own", () => {
  it("a library photo leaves with the Reel becoming a Story and comes back with it", async () => {
    const photo = await libraryPhoto();
    await setCut({ coverAssetId: photo });
    await schedule();
    await refused({ coverAt: 5 }, edit.COVER_IS_PHOTO);
    await editScheduledCut(scope(), ref, { mode: "story" });
    expect((await records()).links.map((l) => l.role)).toEqual(["primary"]);
    await editScheduledCut(scope(), ref, { mode: "reels-only" });
    const r = await records();
    expect(r.links.map((l) => [l.slotIndex, l.role])).toEqual([[0, "primary"], [1, "cover"]]);
    expect(r.links[1].assetId).toBe(photo);
    expect(r.draft.metaJson).not.toHaveProperty("coverAtMs");
    expect(r.draft.caption).toBe("Hello");
  });

  it("a frame uploaded when it was scheduled: another frame is refused, the same one and other changes are fine", async () => {
    await schedule();
    await uploadedCover();
    await refused({ coverAt: 5, caption: "New" }, edit.COVER_IS_UPLOADED);
    await editScheduledCut(scope(), ref, { coverAt: 1, caption: "New", mode: "trial-manual" });
    const r = await records();
    expect(r.draft).toMatchObject({ caption: "New", metaJson: { trialReel: "manual" } });
    expect(r.links).toHaveLength(2);
  });
});

describe("refusals change nothing", () => {
  it("a cut that is not scheduled, or whose post was taken off the calendar", async () => {
    await expect(editScheduledCut(scope(), ref, { caption: "New" })).rejects.toThrow(edit.NOT_SCHEDULED);
    await schedule();
    await db.delete(schema.posts).where(eq(schema.posts.id, (await records()).post.id));
    await expect(editScheduledCut(scope(), ref, { caption: "New" })).rejects.toThrow(edit.NOT_SCHEDULED);
  });

  it.each([
    ["publishing", { status: "publishing" as const }, edit.ALREADY_PUBLISHING],
    ["due", { scheduledFor: new Date(Date.now() - 1000) }, edit.ALREADY_PUBLISHING],
    ["posted", { status: "published" as const }, edit.ALREADY_POSTED],
    ["failed", { status: "failed" as const }, edit.POST_FAILED],
  ])("a post that is %s", async (_name, over, message) => {
    await schedule();
    await setPost(over);
    await refused({ caption: "New", when: MUCH_LATER }, message);
  });

  it("a past time, a bad cover, an empty caption, bad lists, nothing at all", async () => {
    await schedule();
    await refused({ when: new Date(Date.now() - HOUR) }, /in the past/);
    await refused({ coverAt: 99 }, "the cover frame is outside the video");
    await refused({ caption: "  " }, "caption is empty");
    await refused({ collaborators: ["a", "b", "c", "d"] }, "Instagram allows up to 3 collaborators on a post.");
    await refused({ userTags: ["not a name"] }, /not an Instagram username/);
    await refused({}, edit.NOTHING_TO_CHANGE);
  });

  it("a Story with collaborators, a caption or a cover, and a video too long or too big to be one", async () => {
    await schedule();
    await refused({ mode: "story", collaborators: ["alice"] }, /Story can't have collaborators/);
    await setCut({ seconds: 95 });
    await refused({ mode: "story" }, /at most 60 seconds/);
    await setCut({ seconds: 20 });
    await db.update(schema.mediaObjects).set({ sizeBytes: 120 * 1024 * 1024 }).where(eq(schema.mediaObjects.id, (await records()).cut.mediaId!));
    await refused({ mode: "story" }, /100 MB/);
    await db.update(schema.mediaObjects).set({ sizeBytes: 3000 });
    await editScheduledCut(scope(), ref, { mode: "story" });
    await refused({ collaborators: ["alice"] }, /Story can't have collaborators/);
    await refused({ caption: "Words" }, edit.STORY_NO_CAPTION);
    await refused({ coverAt: 5 }, edit.STORY_NO_COVER);
  });

  it("a picture piece's place and cover", async () => {
    await carousel();
    await schedule({ mode: undefined });
    await refused({ mode: "reels-only" }, /always goes on the grid/);
    await refused({ mode: "story" }, /shaped for the grid/);
    await refused({ coverAt: 1 }, /first picture is the cover/);
  });

  it("a photo Story's place, caption and collaborators", async () => {
    await photoStory();
    await schedule({ mode: undefined, caption: "" });
    await refused({ mode: "normal" }, /can only go to Story/);
    await refused({ caption: "Words" }, edit.STORY_NO_CAPTION);
    await refused({ collaborators: ["alice"] }, /Story can't have collaborators/);
    await editScheduledCut(scope(), ref, { when: MUCH_LATER, userTags: ["erin"] });
    expect((await records()).draft.metaJson.userTags).toEqual(["erin"]);
  });
});

describe("the publisher", () => {
  it("posts what the edit says", async () => {
    await schedule({ collaborators: ["alice"] });
    await editScheduledCut(scope(), ref, { caption: "New", mode: "trial-auto", coverAt: 2, userTags: ["erin"], collaborators: ["bob"] });
    const { post } = await records();
    const sent: Array<{ post: Post; assets: Asset[] }> = [];
    const publisher = { publish: async (p: Post, assets: Asset[]) => { sent.push({ post: p, assets }); return { externalId: "", url: "", pending: true, containerId: "c" }; } } as unknown as Publisher;
    vi.stubEnv("R2_ACCOUNT_ID", "acc"); vi.stubEnv("R2_ACCESS_KEY_ID", "key"); vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret"); vi.stubEnv("R2_BUCKET", "bucket");
    await publishDuePosts({ db: db as never, getPublisherFor: () => publisher, now: () => new Date(LATER.getTime() + 1000), sendAlert: async () => undefined as never });
    vi.unstubAllEnvs();
    const mine = sent.find((s) => s.post.id === post.id);
    expect(mine?.post).toMatchObject({ format: "reel", caption: "New", trial: "auto", reels_only: false, thumb_offset_ms: 2000, collaborators: ["bob"], user_tags: ["erin"] });
    expect(mine?.assets.map((x) => x.role)).toEqual(["primary"]);
    await refused({ caption: "Too late" }, edit.ALREADY_PUBLISHING);
  });
});

describe("the routes", () => {
  const patch = async (body: Record<string, unknown>) => {
    const res = await callRoute("app/api/reels/schedule/route.ts", "PATCH", { body: { ref, ...body } });
    return { status: res.status, json: (await res.json()) as { cut?: Record<string, unknown>; error?: string } };
  };
  it("PATCH /api/reels/schedule answers with the cut, and refuses opening text, unknown fields and past times", async () => {
    await schedule();
    expect(await patch({ caption: "New", when: MUCH_LATER.toISOString() })).toMatchObject({ status: 200, json: { cut: { ref, caption: "New", stage: "scheduled", scheduledFor: MUCH_LATER.toISOString() } } });
    expect(await patch({ hook: "Text" })).toEqual({ status: 400, json: { error: edit.HOOK_IN_VIDEO } });
    expect(await patch({ title: "x" })).toEqual({ status: 400, json: { error: "invalid request" } });
    expect(await patch({ mode: "everywhere" })).toEqual({ status: 400, json: { error: "invalid request" } });
    expect(await patch({ when: new Date(Date.now() - HOUR).toISOString() })).toMatchObject({ status: 400, json: { error: expect.stringMatching(/in the past/) } });
  });

  it("PATCH /api/posts/[id] moves the cut's time with the post, and nothing when the post is not queued", async () => {
    await schedule();
    const { post, cut } = await records();
    const move = (when: Date) => callRoute("app/api/posts/[id]/route.ts", "PATCH", { params: { id: post.id }, body: { scheduledFor: when.toISOString() } });
    expect((await move(MUCH_LATER)).status).toBe(200);
    const r = await records();
    expect(r.post.scheduledFor).toEqual(MUCH_LATER);
    expect(r.cut).toEqual({ ...cut, scheduledFor: MUCH_LATER.toISOString(), updatedAt: r.cut.updatedAt });
    await setPost({ status: "publishing" });
    expect((await move(LATER)).status).toBe(409);
    expect((await records()).cut.scheduledFor).toBe(MUCH_LATER.toISOString());
  });

  it("PATCH /api/posts/[id] still moves a post that has no cut", async () => {
    await db.update(schema.posts).set({ status: "queued" }).where(eq(schema.posts.id, a.postId));
    const res = await callRoute("app/api/posts/[id]/route.ts", "PATCH", { params: { id: a.postId }, body: { scheduledFor: MUCH_LATER.toISOString() } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { post: { scheduledFor: string } } }).data.post.scheduledFor).toBe(MUCH_LATER.toISOString());
  });
});
