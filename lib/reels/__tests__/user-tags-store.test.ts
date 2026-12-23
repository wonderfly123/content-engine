/**
 * "Tag people" on an uploaded cut: saved with Final review's save_choices, kept in the plan, and carried into the
 * scheduled draft (`drafts.meta_json.userTags`) that the publish step sends to Instagram. Same in-memory database as
 * cloud-store.test.ts; R2 is mocked.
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

import { scheduleUploadedCut } from "@/lib/reels/schedule-cloud";
import { acceptCut, patchCut } from "@/lib/reels/stores/review";

let db: TestDb;
let a: Seeded;
let ref: string;
const scope = () => ({ workspaceId: a.workspaceId, brandId: a.brandId, slug: a.slug });
const cutOf = async () => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref)))[0].cut;
const LATER = new Date(Date.now() + 3 * 60 * 60 * 1000);
const toFinal = () => acceptCut(scope(), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  ref = await seedReelCut(db, a, "Alpha");
});

describe("save_choices with userTags", () => {
  it("saves the cleaned list, an empty list clears it, a Story keeps it", async () => {
    await toFinal();
    await patchCut(scope(), ref, { action: "save_choices", caption: "c", mode: "normal", coverAt: 1, userTags: [" @Friend ", "friend", "other.one"] }, false);
    expect((await cutOf()).userTags).toEqual(["friend", "other.one"]);
    // Not part of the save: the saved list stays.
    await patchCut(scope(), ref, { action: "save_choices", caption: "c", mode: "normal", coverAt: 1 }, false);
    expect((await cutOf()).userTags).toEqual(["friend", "other.one"]);
    await patchCut(scope(), ref, { action: "save_choices", caption: "c", mode: "normal", coverAt: 1, userTags: [] }, false);
    expect((await cutOf()).userTags).toBeUndefined();
    await patchCut(scope(), ref, { action: "save_choices", caption: "c", mode: "normal", coverAt: 1, userTags: ["a"] }, false);
    await patchCut(scope(), ref, { action: "save_choices", caption: "", mode: "story", coverAt: null }, false);
    expect((await cutOf()).userTags).toEqual(["a"]);
    await patchCut(scope(), ref, { action: "save_choices", caption: "", mode: "story", coverAt: null, userTags: ["b"] }, false);
    expect((await cutOf()).userTags).toEqual(["b"]);
  });

  it("refuses more than 20 and a bad username, on a Story too", async () => {
    await toFinal();
    const many = Array.from({ length: 21 }, (_, i) => `user${i}`);
    await expect(patchCut(scope(), ref, { action: "save_choices", caption: "c", mode: "normal", coverAt: 1, userTags: many }, false)).rejects.toThrow(/up to 20/);
    await expect(patchCut(scope(), ref, { action: "save_choices", caption: "c", mode: "normal", coverAt: 1, userTags: ["no spaces"] }, false)).rejects.toThrow(/not an Instagram username/);
    await expect(patchCut(scope(), ref, { action: "save_choices", caption: "", mode: "story", coverAt: null, userTags: ["no spaces"] }, false)).rejects.toThrow(/not an Instagram username/);
    expect((await cutOf()).userTags).toBeUndefined();
  });
});

describe("plans and scheduling", () => {
  it("set_plan keeps the cleaned tags", async () => {
    await toFinal();
    const view = await patchCut(scope(), ref, { action: "set_plan", plan: { date: "2027-01-07", time: "11:00", mode: "normal", collaborators: [], userTags: ["@Tagged"] } }, false);
    expect(view.plan).toEqual({ date: "2027-01-07", time: "11:00", mode: "normal", collaborators: [], userTags: ["tagged"] });
    const story = await patchCut(scope(), ref, { action: "set_plan", plan: { date: "2027-01-07", time: "11:00", mode: "story", collaborators: [], userTags: ["a"] } }, false);
    expect(story.plan).toMatchObject({ mode: "story", userTags: ["a"] });
    await expect(patchCut(scope(), ref, { action: "set_plan", plan: { date: "2027-01-07", time: "11:00", mode: "story", collaborators: ["a"] } }, false)).rejects.toThrow(/Story can't have collaborators/);
  });

  it("a scheduled Reel carries the tags into the draft and onto the cut", async () => {
    await toFinal();
    const view = await scheduleUploadedCut(scope(), ref, { caption: "Go", when: LATER, mode: "normal", coverAt: 2, userTags: ["@One", "two"] });
    expect(view.userTags).toEqual(["one", "two"]);
    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, view.postId!));
    const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, post.draftId));
    expect(draft.metaJson).toMatchObject({ userTags: ["one", "two"] });
  });

  it("a scheduled Reel without tags writes no userTags", async () => {
    await toFinal();
    const view = await scheduleUploadedCut(scope(), ref, { caption: "Go", when: LATER, mode: "normal", coverAt: 2 });
    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, view.postId!));
    const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, post.draftId));
    expect(draft.metaJson).not.toHaveProperty("userTags");
    expect(view.userTags).toBeUndefined();
  });

  it("refuses a bad mention and any collaborator on a Story schedule", async () => {
    await toFinal();
    await expect(scheduleUploadedCut(scope(), ref, { caption: "", when: LATER, mode: "story", userTags: ["no spaces"] })).rejects.toThrow(/not an Instagram username/);
    await expect(scheduleUploadedCut(scope(), ref, { caption: "", when: LATER, mode: "story", collaborators: ["a"] })).rejects.toThrow(/Story can't have collaborators/);
  });
});
