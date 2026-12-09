/**
 * The cloud store for uploaded cuts (lib/reels/stores/(cloud.ts, review.ts)) and their scheduling from R2
 * (lib/reels/schedule-cloud.ts, mirroring lib/editor/__tests__/schedule.test.ts). Every read and write is held to
 * the scope's brand and workspace; views carry no storage keys. In-memory database; R2 is mocked.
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
const r2 = vi.hoisted(() => ({ presignGet: vi.fn((key: string, expires?: number) => `https://r2.test/get/${key}?exp=${expires}`) }));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));

import { scheduleUploadedCut, unscheduleUploadedCut } from "@/lib/reels/schedule-cloud";
import { getUploadedCut, listUploadedCuts, updateUploadedCut, uploadedMediaUrl } from "@/lib/reels/stores/cloud";
import { acceptCut, deleteCut, patchCut } from "@/lib/reels/stores/review";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let ref: string;
const scopeOf = (s: Seeded) => ({ workspaceId: s.workspaceId, brandId: s.brandId, slug: s.slug });
const rowOf = async (id: string) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id)))[0];
const LATER = new Date(Date.now() + 3 * 60 * 60 * 1000);
const approve = { caption: "Go time", when: LATER, mode: "trial-manual" as const, coverAt: 2 };

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  ref = await seedReelCut(db, a, "Alpha");
  await seedReelCut(db, b, "Beta");
  vi.clearAllMocks();
});

describe("reading", () => {
  it("lists only the scope's brand, with no storage keys, and finds nothing through another scope", async () => {
    const cuts = await listUploadedCuts(scopeOf(a));
    expect(cuts.map((c) => c.ref)).toEqual([ref]);
    expect(cuts[0]).toMatchObject({ preview: "preview", final: "final", brand: "alpha", job: "alpha-job", id: "cut-1", version: 1 });
    expect(JSON.stringify(cuts)).not.toMatch(/ws\/|mediaId/);
    expect(await getUploadedCut(scopeOf(b), ref)).toBeNull();
    // Same brand id, wrong workspace: still nothing.
    expect(await getUploadedCut({ ...scopeOf(a), workspaceId: b.workspaceId }, ref)).toBeNull();
    await expect(updateUploadedCut(scopeOf(b), ref, (c) => { c.caption = "x"; })).rejects.toThrow("cut not found");
    await expect(uploadedMediaUrl(scopeOf(b), ref, "preview")).resolves.toBeNull();
  });

  it("mints a short link to the file per request", async () => {
    const key = (await rowOf(ref)).cut.preview;
    expect(await uploadedMediaUrl(scopeOf(a), ref, "final")).toBe(`https://r2.test/get/${key}?exp=600`);
    expect(r2.presignGet).toHaveBeenCalledWith(key, 600);
  });

  it("leaves deleted and unfinished rows out", async () => {
    await deleteCut(scopeOf(a), ref);
    expect(await listUploadedCuts(scopeOf(a))).toEqual([]);
    expect((await rowOf(ref)).status).toBe("deleted");
    await expect(patchCut(scopeOf(a), ref, { action: "save_caption", caption: "x" }, false)).rejects.toThrow("cut not found");
  });
});

describe("reviewing", () => {
  it("Send back keeps adding notes; a note on a finished cut sends it back to the maker", async () => {
    await patchCut(scopeOf(a), ref, { action: "request_changes", note: "Shorter" }, false);
    await patchCut(scopeOf(a), ref, { action: "request_changes", note: "Brighter" }, false);
    expect((await rowOf(ref)).cut).toMatchObject({ note: "Shorter\nBrighter", changesRequested: true, stage: "cut_review" });
    await patchCut(scopeOf(a), ref, { action: "remove_note", remove: { kind: "overall", index: 0, text: "Shorter" } }, false);
    expect((await rowOf(ref)).cut.note).toBe("Brighter");

    await acceptCut(scopeOf(a), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
    expect((await rowOf(ref)).cut).toMatchObject({ stage: "final_review", note: "", changesRequested: false });
    await patchCut(scopeOf(a), ref, { action: "request_changes", note: "Swap the last shot" }, false);
    expect((await rowOf(ref)).cut).toMatchObject({ stage: "editing", changesRequested: true });
  });

  it("Save for later keeps the Final review choices; outside Final review it is refused", async () => {
    const choices = { action: "save_choices" as const, caption: "  Ready  ", mode: "trial-auto" as const, coverAt: 3 };
    await expect(patchCut(scopeOf(a), ref, choices, false)).rejects.toThrow("this cut is not in Final review");
    await acceptCut(scopeOf(a), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
    await patchCut(scopeOf(a), ref, choices, false);
    const saved = (await rowOf(ref)).cut;
    expect(saved).toMatchObject({ stage: "final_review", caption: "Ready", trial: "auto", placement: null, coverAt: 3 });
    expect(typeof saved.choicesSavedAt).toBe("string");
    await patchCut(scopeOf(a), ref, { action: "save_choices", caption: "x", mode: "story", coverAt: null }, false);
    expect((await rowOf(ref)).cut).toMatchObject({ placement: "story", trial: null });
    expect((await rowOf(ref)).cut.coverAt).toBeUndefined();
    await patchCut(scopeOf(a), ref, { action: "request_changes", note: "Again" }, false);
    expect((await rowOf(ref)).cut.choicesSavedAt).toBeUndefined();
  });

  it("set_plan plans a cut in Final review only, checks it, clears it, and scheduling drops it", async () => {
    const plan = { date: "2027-01-07", time: "11:00", mode: "normal" as const, collaborators: ["@Bloomingdales"], season: "winter" as const };
    await expect(patchCut(scopeOf(a), ref, { action: "set_plan", plan }, false)).rejects.toThrow("Only a cut in Final review can be planned.");
    await acceptCut(scopeOf(a), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
    const view = await patchCut(scopeOf(a), ref, { action: "set_plan", plan }, false);
    expect(view.plan).toEqual({ ...plan, collaborators: ["bloomingdales"] });
    await expect(patchCut(scopeOf(a), ref, { action: "set_plan", plan: { ...plan, mode: "trial-manual" } }, false)).rejects.toThrow(/trial Reel/);
    await expect(patchCut(scopeOf(a), ref, { action: "set_plan", plan: { ...plan, date: "2027-02-30" } }, false)).rejects.toThrow(/YYYY-MM-DD/);
    expect((await rowOf(ref)).cut.plan?.date).toBe("2027-01-07");
    await patchCut(scopeOf(a), ref, { action: "set_plan", plan: null }, false);
    expect((await rowOf(ref)).cut.plan).toBeUndefined();
    await patchCut(scopeOf(a), ref, { action: "set_plan", plan }, false);
    await scheduleUploadedCut(scopeOf(a), ref, approve);
    expect((await rowOf(ref)).cut).toMatchObject({ stage: "scheduled" });
    expect((await rowOf(ref)).cut.plan).toBeUndefined();
  });

  it("Save text keeps the opening text without accepting, in first review and Final review", async () => {
    await patchCut(scopeOf(a), ref, { action: "save_hook", hook: "  New words  " }, false);
    expect((await rowOf(ref)).cut).toMatchObject({ stage: "cut_review", hook: "New words" });
    await acceptCut(scopeOf(a), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
    await patchCut(scopeOf(a), ref, { action: "save_hook", hook: "Later" }, false);
    expect((await rowOf(ref)).cut).toMatchObject({ stage: "final_review", hook: "Later" });
    await patchCut(scopeOf(a), ref, { action: "save_choices", caption: "c", mode: "normal", coverAt: 1, hook: "With choices" }, false);
    expect((await rowOf(ref)).cut.hook).toBe("With choices");
  });

  it("Accept with a trim goes to the maker with the trim; without one, straight to Final review", async () => {
    const trimmed = await acceptCut(scopeOf(a), ref, { keep: [{ from: 1, to: 8 }, { from: 10, to: 20 }], voice: false, hook: "", placement: null, audio: null }, false);
    expect(trimmed.stage).toBe("editing");
    expect((await rowOf(ref)).cut.edits).toEqual({ keep: [{ from: 1, to: 8 }, { from: 10, to: 20 }], seconds: 17 });
  });

  it("refuses what an uploaded cut cannot do", async () => {
    await expect(acceptCut(scopeOf(a), ref, { keep: null, voice: true, hook: "", placement: null, audio: null }, false)).rejects.toThrow(/voice-over/);
    await expect(acceptCut(scopeOf(a), ref, { keep: null, voice: false, hook: "Hello", placement: null, audio: null }, false)).rejects.toThrow(/Opening text/);
    await expect(patchCut(scopeOf(a), ref, { action: "save_voice_script" }, false)).rejects.toThrow(/voice-over/);
    await expect(patchCut(scopeOf(a), ref, { action: "request_changes", note: "x", clipNotes: [{ clip: 1, from: 0, to: 1, text: "x" }] }, false)).rejects.toThrow(/pinned to clips/);
    await expect(patchCut(scopeOf(a), ref, { action: "request_changes", note: " " }, false)).rejects.toThrow(/say what should change/);
    expect((await rowOf(ref)).cut.stage).toBe("cut_review");
  });

  it("two saves at once both land (the row is locked for each)", async () => {
    await Promise.all([
      patchCut(scopeOf(a), ref, { action: "request_changes", note: "One" }, false),
      patchCut(scopeOf(a), ref, { action: "request_changes", note: "Two" }, false),
      patchCut(scopeOf(a), ref, { action: "save_caption", caption: "New caption" }, false),
    ]);
    const cut = (await rowOf(ref)).cut;
    expect(cut.note?.split("\n").sort()).toEqual(["One", "Two"]);
    expect(cut.caption).toBe("New caption");
  });

  it("deletes a cut after it is accepted into Final review", async () => {
    await acceptCut(scopeOf(a), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
    await deleteCut(scopeOf(a), ref);
    expect((await rowOf(ref)).status).toBe("deleted");
  });
});

describe("scheduleUploadedCut", () => {
  it("refuses a cut that is not in Final review", async () => {
    await expect(scheduleUploadedCut(scopeOf(a), ref, approve)).rejects.toThrow("not ready for final approval");
  });

  it("puts it on the calendar as a Reel from R2, with its caption and cover, and the cut moves to scheduled", async () => {
    await acceptCut(scopeOf(a), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
    const key = (await rowOf(ref)).cut.final;
    const view = await scheduleUploadedCut(scopeOf(a), ref, approve);
    expect(view).toMatchObject({ stage: "scheduled", caption: "Go time", coverAt: 2, trial: "manual", scheduledFor: LATER.toISOString() });
    expect(JSON.stringify(view)).not.toContain("ws/");

    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, view.postId!));
    expect(post).toMatchObject({ status: "queued", brandId: a.brandId, scheduledFor: LATER });
    const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, post.draftId));
    expect(draft).toMatchObject({ format: "reel", caption: "Go time", status: "scheduled" });
    expect(draft.metaJson).toMatchObject({ reelCutId: ref, version: 1, coverAtMs: 2000, trialReel: "manual" });
    const [link] = await db.select().from(schema.draftAssets).where(eq(schema.draftAssets.draftId, draft.id));
    const [asset] = await db.select().from(schema.assets).where(eq(schema.assets.id, link.assetId));
    expect(asset).toMatchObject({ storageUrl: `r2://${key}`, brandId: a.brandId, section: "finished_edits", sizeBytes: null });

    // Scheduled: a second approval is refused.
    await expect(scheduleUploadedCut(scopeOf(a), ref, approve)).rejects.toThrow("not ready for final approval");
  });

  it("refuses opening text, a time in the past, a cover past the end, and a brand without Instagram", async () => {
    await acceptCut(scopeOf(a), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
    await expect(scheduleUploadedCut(scopeOf(a), ref, { ...approve, hook: "Hi" })).rejects.toThrow(/Opening text/);
    await expect(scheduleUploadedCut(scopeOf(a), ref, { ...approve, when: new Date(Date.now() - 1000) })).rejects.toThrow(/in the past/);
    await expect(scheduleUploadedCut(scopeOf(a), ref, { ...approve, coverAt: 25 })).rejects.toThrow(/outside the video/);
    await db.update(schema.channelConnections).set({ status: "expired" }).where(eq(schema.channelConnections.brandId, a.brandId));
    await expect(scheduleUploadedCut(scopeOf(a), ref, approve)).rejects.toThrow(/no connected Instagram/);
    expect(await db.select().from(schema.posts).where(eq(schema.posts.status, "queued"))).toHaveLength(0);
  });

  it("never schedules another brand's cut", async () => {
    await acceptCut(scopeOf(a), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
    await expect(scheduleUploadedCut(scopeOf(b), ref, approve)).rejects.toThrow("cut not found");
    expect((await rowOf(ref)).cut.stage).toBe("final_review");
  });

  it("Unschedule takes the post off the calendar and the cut back to Final review", async () => {
    await acceptCut(scopeOf(a), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
    const { postId } = await scheduleUploadedCut(scopeOf(a), ref, approve);
    await expect(unscheduleUploadedCut(scopeOf(b), ref)).rejects.toThrow("cut not found");
    const back = await unscheduleUploadedCut(scopeOf(a), ref);
    expect(back.stage).toBe("final_review");
    expect(back.postId).toBeUndefined();
    expect(await db.select().from(schema.posts).where(eq(schema.posts.id, postId!))).toHaveLength(0);
    // And it can be scheduled again.
    expect((await scheduleUploadedCut(scopeOf(a), ref, approve)).stage).toBe("scheduled");
  });

  it("a post taken off the Calendar puts the cut back in Final review; a posted one shows as posted", async () => {
    await acceptCut(scopeOf(a), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
    const { postId } = await scheduleUploadedCut(scopeOf(a), ref, approve);
    await db.update(schema.posts).set({ status: "published" }).where(eq(schema.posts.id, postId!));
    expect((await listUploadedCuts(scopeOf(a)))[0].stage).toBe("posted");
    await expect(unscheduleUploadedCut(scopeOf(a), ref)).rejects.toThrow(/already posted/);
    await db.delete(schema.posts).where(eq(schema.posts.id, postId!));
    const [unscheduled] = await listUploadedCuts(scopeOf(a));
    expect(unscheduled.stage).toBe("final_review");
    expect(unscheduled.postId).toBeUndefined();
    expect((await scheduleUploadedCut(scopeOf(a), ref, approve)).stage).toBe("scheduled");
  });
});
