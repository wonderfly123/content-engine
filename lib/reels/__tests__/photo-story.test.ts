/**
 * A photo Story (one picture, shape "story", 1080x1920): the frame rules, the
 * plan and calendar rules that keep it off the grid, and scheduling it from the app and from schedule_cuts.
 * In-memory database.
 */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  delete process.env.CF_RENDER_URL;
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/mcp/first-use", () => ({ recordConnectorUse: async () => {}, hasUsedConnector: async () => false }));

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { pictureScheduleBody, pictureSubtitle, slideAspect } from "@/components/reels/picture-logic";
import { postMark } from "@/lib/calendar/post-view";
import { plannedItems } from "@/lib/instagram/grid";
import { defaultMcpAccess } from "@/lib/mcp/access";
import { registerTools } from "@/lib/mcp/registry";
import { planFromInput } from "@/lib/mcp/tools/plan";
import { postingTools } from "@/lib/mcp/tools/posting";
import { checkPlan } from "@/lib/reels/plan";
import { fillPlan } from "@/lib/reels/plan-fill";
import { isFeedPost, movePlan, newPlan, onGrid, placeMark, planProblems, type Planned } from "@/lib/reels/plan-layout";
import { scheduleBody, type ScheduleCut } from "@/lib/reels/plan-schedule";
import { scheduleUploadedCut, unscheduleUploadedCut } from "@/lib/reels/schedule-cloud";
import { approveCut } from "@/lib/reels/schedule-row";
import { isPictureStory, postFrameOf, STORY_FRAME } from "@/lib/reels/slide-frame";
import type { ReelCutView, SlideFile } from "@/lib/reels/stores/types";

const story = { ref: "r", title: "t", kind: "image" as const, caption: "", stage: "final_review" as const, collaborators: ["friend"], slideSize: { ...STORY_FRAME }, slides: ["slide-01.jpg"] };
const plan = { date: "2030-07-15", time: "09:00", mode: "story" as const, collaborators: [] };

describe("frame and plan rules", () => {
  it("is a Story only by its stored frame; a frame worked out from a tall slide stays 4:5", () => {
    expect(postFrameOf({ postFrame: { ...STORY_FRAME } })).toEqual(STORY_FRAME);
    const old = { kind: "image", slides: [{ width: 1080, height: 1920 }] as SlideFile[] };
    expect(postFrameOf(old)).toEqual({ width: 1080, height: 1350 });
    expect(isPictureStory(old)).toBe(false);
    expect(isPictureStory({ kind: "carousel", postFrame: STORY_FRAME })).toBe(false);
  });
  it("is planned as a Story only, never counted or shown as a grid or feed post", () => {
    expect(checkPlan(plan, true, true).ok).toBe(true);
    expect(checkPlan({ ...plan, mode: "normal" }, true, true)).toMatchObject({ ok: false });
    expect(checkPlan(plan, true)).toMatchObject({ ok: false });
    expect(planFromInput({ cut_ref: "r", date: plan.date, time: plan.time, place: "story" }, "image", true).ok).toBe(true);
    const made = newPlan(story, plan.date, "feed");
    expect(made).toMatchObject({ ok: true, plan: { mode: "story", collaborators: [] } });
    expect(movePlan(plan, plan.date, "trial", true).ok).toBe(false);
    const planned = { ...story, plan } as unknown as Planned;
    expect([placeMark(planned), onGrid(planned), isFeedPost(planned)]).toEqual(["story", false, false]);
    expect(planProblems(planned, [], new Date())).toEqual([]);
    const filled = fillPlan([story], [], { start: "2030-07-15", feedPerDay: 1, trialPerDay: 0 });
    expect(filled).toMatchObject({ ok: true, placed: [], left: [{ ref: "r" }] });
    expect(scheduleBody(planned as unknown as ScheduleCut)).toEqual({ ref: "r", caption: "", when: expect.any(String), mode: "story" });
  });
  it("shows as 9:16, labelled Story, and stays off the profile grid", () => {
    expect(slideAspect(story)).toBe(9 / 16);
    expect(slideAspect({ slideSize: { width: 1080, height: 1920 }, kind: "carousel" })).toBe(0.8);
    expect(pictureSubtitle(story)).toBe("Photo Story");
    expect(pictureScheduleBody(story, "ignored", "2030-07-15T09:00", ["a"], ["b"])).toEqual({ ref: "r", caption: "", when: expect.any(String), mode: "story", userTags: ["b"] });
    expect(postMark({ format: "story" }, { kind: "image", placement: "story" })).toBe("story");
    const [item] = plannedItems([{ ...story, plan } as unknown as ReelCutView], () => new Date("2030-07-15T09:00:00Z"));
    expect(item.offGrid).toMatch(/Story/);
  });
});

let db: TestDb;
let a: Seeded;
let ref: string;
const scopeOf = (s: Seeded) => ({ workspaceId: s.workspaceId, brandId: s.brandId, slug: s.slug });
const LATER = new Date(Date.now() + 3 * 60 * 60 * 1000);
const stored = async () => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref)))[0].cut;
const postCount = async () => (await db.select().from(schema.posts)).length;

async function makePicture(height: 1920 | 1350, over: Record<string, unknown> = {}) {
  const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
  const slides: SlideFile[] = [{ file: "slide-01.jpg", key: "ws/w/p/slide-01.jpg", sizeBytes: 1000, mediaId: null, width: 1080, height }];
  const cut = { ...row.cut, stage: "final_review", seconds: 0, kind: "image", slides, postFrame: { width: 1080, height }, caption: "Kept", ...over } as typeof row.cut;
  await db.update(schema.reelCuts).set({ cut }).where(eq(schema.reelCuts.id, ref));
}
async function postedAs(postId: string) {
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, post.draftId));
  const [brief] = await db.select().from(schema.briefs).where(eq(schema.briefs.id, draft.briefId));
  const [link] = await db.select().from(schema.draftAssets).where(eq(schema.draftAssets.draftId, draft.id));
  const [asset] = await db.select().from(schema.assets).where(eq(schema.assets.id, link.assetId));
  return { draft, brief, asset };
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  ref = await seedReelCut(db, a, "Alpha", "final_review");
});

describe("scheduling a photo Story", () => {
  it("approves without a caption as a story draft with nobody on it; unschedule takes it back", async () => {
    await makePicture(1920);
    const { cut } = await approveCut(scopeOf(a), ref, { caption: "", when: LATER, mode: "story" }, false);
    expect(cut).toMatchObject({ stage: "scheduled", placement: "story", caption: "Kept" });
    const { draft, brief, asset } = await postedAs(cut.postId!);
    expect(draft).toMatchObject({ format: "story", caption: "" });
    expect(draft.metaJson).not.toHaveProperty("collaborators");
    expect(brief.format).toBe("story");
    expect(asset).toMatchObject({ kind: "image", height: 1920, sizeBytes: 1000 });
    expect(asset.tags).toContain("story");
    expect((await unscheduleUploadedCut(scopeOf(a), ref)).stage).toBe("final_review");
  });
  it("refuses a shape and a mode that disagree, collaborators on a Story, and leaves nothing behind", async () => {
    const before = await postCount();
    await makePicture(1920);
    const input = { caption: "x", when: LATER };
    await expect(scheduleUploadedCut(scopeOf(a), ref, { ...input, mode: "normal" })).rejects.toThrow(/only go to Story/);
    await expect(scheduleUploadedCut(scopeOf(a), ref, { ...input, collaborators: ["friend"] })).rejects.toThrow(/Story/);
    await makePicture(1350);
    await expect(scheduleUploadedCut(scopeOf(a), ref, { ...input, mode: "story" })).rejects.toThrow(/shaped for the grid/);
    await expect(approveCut(scopeOf(a), ref, { ...input, mode: "story" }, false)).rejects.toThrow(/shaped for the grid/);
    await expect(scheduleUploadedCut(scopeOf(a), ref, { caption: "", when: LATER })).rejects.toThrow(/caption is empty/);
    expect(await postCount()).toBe(before);
  });
});

async function schedule(row: Record<string, unknown>, dry = false): Promise<Record<string, any>> {
  const runs = new Map<string, (a: unknown) => Promise<{ content: Array<{ text: string }> }>>();
  registerTools({ registerTool: (n: string, _c: never, run: never) => void runs.set(n, run) } as unknown as McpServer, postingTools, {
    requireUser: async () => a.user,
    requireWorkspace: async () => ({ workspaceId: a.workspaceId, role: "brand_admin" }),
    requireBrand: async () => ({ id: a.brandId, slug: a.slug, name: "Alpha brand", workspaceId: a.workspaceId, role: "brand_admin" }),
    getMcpAccess: async () => ({ ...defaultMcpAccess(), posting: "write" }),
  });
  const res = await runs.get("schedule_cuts")!({ brand: a.slug, dry_run: dry, rows: [{ cut_ref: ref, when: "2030-07-15T09:00:00-05:00", ...row }] });
  return JSON.parse(res.content[0].text).results[0];
}

describe("schedule_cuts with a photo Story", () => {
  it("needs no place or caption and leaves stored collaborators off", async () => {
    await makePicture(1920, { caption: "", collaborators: ["friend"], userTags: ["other"] });
    expect(await schedule({}, true)).toMatchObject({ ok: true, problems: [], place: "story", caption: "", collaborators: [], user_tags: ["other"] });
    const done = await schedule({ place: "story" });
    expect(done).toMatchObject({ ok: true, post_id: expect.any(String) });
    expect((await postedAs(done.post_id)).draft).toMatchObject({ format: "story", caption: "", metaJson: { userTags: ["other"] } });
    expect((await stored()).collaborators).toBeUndefined();
  });
  it("refuses another place, collaborators asked for, and a grid picture asked to go to Story", async () => {
    await makePicture(1920);
    expect((await schedule({ place: "grid" })).problems).toEqual(["A photo Story can only go to Story."]);
    expect((await schedule({ collaborators: ["friend"] })).ok).toBe(false);
    expect(await schedule({ user_tags: ["@Friend"] }, true)).toMatchObject({ ok: true, user_tags: ["friend"] });
    expect((await schedule({ user_tags: ["not a name"] })).problems[0]).toMatch(/not an Instagram username/);
    await makePicture(1350);
    expect((await schedule({ place: "story" })).problems[0]).toMatch(/upload it again with shape story/);
  });
});
