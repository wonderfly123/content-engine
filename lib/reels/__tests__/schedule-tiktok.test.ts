/**
 * Scheduling a finished video to TikTok (lib/reels/schedule-cloud.ts with `tiktok` choices): what is made, what is
 * refused, and that a cut can move between TikTok and Instagram. In-memory database.
 */
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

import { disconnectTikTok, movesWaitingPosts, saveTikTokConnection } from "@/lib/connections/tiktok-account";
import { postMark } from "@/lib/calendar/post-view";
import type { TikTokPostOptions } from "@/lib/publishing/tiktok-options";
import { placementLabel } from "../placement";
import { scheduleUploadedCut, unscheduleUploadedCut } from "../schedule-cloud";
import { editScheduledCut } from "../schedule-edit";
import { approveCut } from "../schedule-row";
import { TIKTOK_NO_MODE, TIKTOK_NO_PEOPLE, TIKTOK_VIDEO_ONLY } from "../schedule-tiktok";

let db: TestDb;
let a: Seeded;
let ref: string;
const LATER = new Date(Date.now() + 3 * 60 * 60 * 1000);
const tiktok: TikTokPostOptions = { privacy: "SELF_ONLY", allowComment: true, allowDuet: false, allowStitch: false, yourBrand: false, brandedContent: false };
const scope = () => ({ workspaceId: a.workspaceId, brandId: a.brandId, slug: a.slug });
const schedule = (extra: Partial<Parameters<typeof scheduleUploadedCut>[2]> = {}) => scheduleUploadedCut(scope(), ref, { caption: "Hello", when: LATER, coverAt: 1, tiktok, ...extra });
const connect = () => saveTikTokConnection(a.brandId, { openId: "o", accessToken: "t", refreshToken: "r", expiresAt: LATER, refreshExpiresAt: null, scopes: [] }, { username: "coco", displayName: null });
async function made(postId: string) {
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, post.draftId));
  return { post, draft };
}

beforeEach(async () => {
  vi.stubEnv("TIKTOK_CLIENT_KEY", "key");
  vi.stubEnv("TIKTOK_CLIENT_SECRET", "secret");
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  ref = await seedReelCut(db, a, "Alpha", "final_review");
  await connect();
});
afterEach(() => vi.unstubAllEnvs());

describe("scheduling to TikTok", () => {
  it("makes a TikTok post that keeps the choices, and says so on the cut and the calendar", async () => {
    const view = await schedule();
    const { post, draft } = await made(view.postId!);
    expect([post.channel, post.status, draft.channel, draft.format, draft.caption]).toEqual(["tiktok", "queued", "tiktok", "reel", "Hello"]);
    expect(draft.metaJson).toMatchObject({ tiktok, coverAtMs: 1000 });
    expect(view).toMatchObject({ stage: "scheduled", platform: "tiktok" });
    expect(placementLabel(view)).toBe("TikTok");
    expect(postMark({ format: draft.format, metaJson: draft.metaJson }, view)).toBe("tiktok");
  });

  it("works without Instagram and without a cover frame", async () => {
    await db.delete(schema.channelConnections).where(and(eq(schema.channelConnections.brandId, a.brandId), eq(schema.channelConnections.channel, "instagram")));
    const { draft } = await made((await schedule({ coverAt: undefined })).postId!);
    expect(draft.metaJson).not.toHaveProperty("coverAtMs");
  });

  it("goes through final approval the same way", async () => {
    expect((await approveCut(scope(), ref, { caption: "Hello", when: LATER, tiktok }, false)).cut.platform).toBe("tiktok");
  });

  it("refuses what TikTok does not have, with nothing made", async () => {
    await expect(schedule({ mode: "story" })).rejects.toThrow(TIKTOK_NO_MODE);
    await expect(schedule({ collaborators: ["alice"] })).rejects.toThrow(TIKTOK_NO_PEOPLE);
    await expect(schedule({ userTags: ["alice"] })).rejects.toThrow(TIKTOK_NO_PEOPLE);
    const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, kind: "carousel" } }).where(eq(schema.reelCuts.id, ref));
    await expect(schedule()).rejects.toThrow(TIKTOK_VIDEO_ONLY);
    expect(await db.select().from(schema.posts).where(eq(schema.posts.channel, "tiktok"))).toEqual([]);
  });

  it("needs a connected account and the app's credentials", async () => {
    vi.stubEnv("TIKTOK_CLIENT_KEY", "");
    await expect(schedule()).rejects.toThrow(/not set up/);
    vi.stubEnv("TIKTOK_CLIENT_KEY", "key");
    await db.update(schema.channelConnections).set({ status: "expired" }).where(eq(schema.channelConnections.channel, "tiktok"));
    await expect(schedule()).rejects.toThrow(/no connected TikTok account/);
  });

  it("can go to Instagram after it is unscheduled", async () => {
    await schedule();
    expect((await unscheduleUploadedCut(scope(), ref)).platform).toBeUndefined();
    const view = await schedule({ tiktok: undefined, mode: "normal" });
    const { post, draft } = await made(view.postId!);
    expect(post.channel).toBe("instagram");
    expect(draft.metaJson).not.toHaveProperty("tiktok");
    expect(view.platform).toBeUndefined();
  });

  it("can be changed while scheduled, but not into an Instagram post", async () => {
    const { postId } = await schedule();
    await editScheduledCut(scope(), ref, { caption: "New words", mode: "normal", collaborators: [] });
    expect((await made(postId!)).draft).toMatchObject({ caption: "New words", metaJson: { tiktok } });
    await expect(editScheduledCut(scope(), ref, { mode: "trial-auto" })).rejects.toThrow(TIKTOK_NO_MODE);
    await expect(editScheduledCut(scope(), ref, { userTags: ["alice"] })).rejects.toThrow(TIKTOK_NO_PEOPLE);
  });

  it("holds the connection while a post waits for it", async () => {
    await schedule();
    expect(await disconnectTikTok(a.brandId, vi.fn())).toMatchObject({ ok: false, problem: expect.stringMatching(/A TikTok post is still scheduled/) });
  });

  it("holds the account while a post waits for it, a failed one about to be tried again too", async () => {
    expect(await movesWaitingPosts(a.brandId, "another")).toBe(false);
    const { postId } = await schedule();
    expect(await movesWaitingPosts(a.brandId, "another")).toBe(true);
    expect(await movesWaitingPosts(a.brandId, "o")).toBe(false);
    await db.update(schema.posts).set({ status: "failed", publishAttempts: 1 }).where(eq(schema.posts.id, postId!));
    expect(await movesWaitingPosts(a.brandId, "another")).toBe(true);
    await db.update(schema.posts).set({ publishAttempts: 3 }).where(eq(schema.posts.id, postId!));
    expect(await movesWaitingPosts(a.brandId, "another")).toBe(false);
  });

  it("can be unscheduled after it finally failed, not while it is going out", async () => {
    const { postId } = await schedule();
    await db.update(schema.posts).set({ status: "publishing", externalContainerId: "v1" }).where(eq(schema.posts.id, postId!));
    await expect(unscheduleUploadedCut(scope(), ref)).rejects.toThrow(/already posting/);
    await db.update(schema.posts).set({ status: "failed", publishAttempts: 3 }).where(eq(schema.posts.id, postId!));
    expect(await unscheduleUploadedCut(scope(), ref)).toMatchObject({ stage: "final_review" });
    expect(await db.select().from(schema.posts).where(eq(schema.posts.id, postId!))).toEqual([]);
  });
});
