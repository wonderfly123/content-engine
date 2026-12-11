/**
 * A library photo as a video cut's cover (lib/reels/cover-photo.ts): who may set it and when (the save_cover_photo review
 * action), and what scheduling puts on the draft (role "cover", no coverAtMs). In-memory database; R2 is never reached.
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
const head = vi.hoisted(() => ({ found: true }));
vi.mock("@/lib/storage/r2", async () => {
  const actual = await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2");
  return { ...actual, headObject: vi.fn(async () => (head.found ? { size: 1000, contentType: "image/jpeg", etag: null } : null)) };
});

import { COVER_PHOTO_FINAL_ONLY, COVER_PHOTO_NO_COPY, COVER_PHOTO_PICTURES, COVER_PHOTO_SCHEDULED, NOT_A_COVER_PHOTO, postableCover, setCoverPhoto } from "@/lib/reels/cover-photo";
import { scheduleUploadedCut } from "@/lib/reels/schedule-cloud";
import { patchCut } from "@/lib/reels/stores/review";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let ref: string;
const scopeOf = (s: Seeded) => ({ workspaceId: s.workspaceId, brandId: s.brandId, slug: s.slug });
const LATER = new Date(Date.now() + 3 * 60 * 60 * 1000);

type AssetSeed = Partial<typeof schema.assets.$inferInsert>;
async function asset(s: Seeded, over: AssetSeed = {}): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(schema.assets).values({
    id, brandId: s.brandId, kind: "image", label: "Pro photo", storageUrl: `r2://ws/${s.workspaceId}/library/${id}/photo.jpg`,
    thumbnailUrl: `r2://ws/${s.workspaceId}/frames/${id}-thumb.jpg`, mimeType: "image/jpeg", sizeBytes: 2_000_000, width: 3000, height: 4000, ...over,
  });
  return id;
}
async function setStage(stage: string, extra: Record<string, unknown> = {}) {
  const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
  await db.update(schema.reelCuts).set({ cut: { ...row.cut, stage, ...extra } as typeof row.cut }).where(eq(schema.reelCuts.id, ref));
}
const storedCut = async () => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref)))[0].cut;
const save = (id: string | null) => patchCut(scopeOf(a), ref, { action: "save_cover_photo", coverAssetId: id }, false);

async function draftOf(postId: string) {
  const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, postId));
  const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, post.draftId));
  const links = await db.select().from(schema.draftAssets).where(eq(schema.draftAssets.draftId, draft.id));
  return { draft, links };
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  ref = await seedReelCut(db, a, "Alpha", "final_review");
  head.found = true;
});

describe("save_cover_photo", () => {
  it("sets a library photo of the brand as the cover in Final review, and null goes back to the frame", async () => {
    const photo = await asset(a);
    const view = await save(photo);
    expect(view.coverAssetId).toBe(photo);
    expect(view.coverAt).toBe(1); // the frame stays as the fallback
    expect((await storedCut()).coverAssetId).toBe(photo);
    const cleared = await save(null);
    expect(cleared.coverAssetId).toBeUndefined();
    expect((await storedCut()).coverAssetId).toBeUndefined();
  });

  it.each([
    ["another brand's photo", async () => asset(b)],
    ["a video", async () => asset(a, { kind: "video", mimeType: "video/mp4" })],
    ["an archived photo", async () => asset(a, { archived: true })],
    ["a photo stored outside the workspace", async () => asset(a, { storageUrl: "https://example.com/photo.jpg" })],
    ["an id that does not exist", async () => crypto.randomUUID()],
  ])("refuses %s and changes nothing", async (_name, make) => {
    await expect(save(await make())).rejects.toThrow(NOT_A_COVER_PHOTO);
    expect((await storedCut()).coverAssetId).toBeUndefined();
  });

  it("is refused outside Final review, while scheduled, and on a picture piece", async () => {
    const photo = await asset(a);
    await setStage("cut_review");
    await expect(save(photo)).rejects.toThrow(COVER_PHOTO_FINAL_ONLY);
    await setStage("scheduled");
    await expect(setCoverPhoto(scopeOf(a), ref, photo)).rejects.toThrow(COVER_PHOTO_SCHEDULED);
    await setStage("final_review", { kind: "carousel" });
    await expect(save(photo)).rejects.toThrow(COVER_PHOTO_PICTURES);
    expect((await storedCut()).coverAssetId).toBeUndefined();
  });

  it("is refused for a cut of another brand (it reads as missing)", async () => {
    const photo = await asset(b);
    await expect(setCoverPhoto(scopeOf(b), ref, photo)).rejects.toThrow("cut not found");
  });
});

describe("postableCover", () => {
  it("sends the original only when it is a JPEG of 8 MB at most", () => {
    expect(postableCover({ mimeType: "image/jpeg", sizeBytes: 2_000_000 })).toBe("original");
    expect(postableCover({ mimeType: "image/jpeg", sizeBytes: 9 * 1024 * 1024 })).toBe("copy");
    expect(postableCover({ mimeType: "image/jpeg", sizeBytes: null })).toBe("copy");
    expect(postableCover({ mimeType: "image/heic", sizeBytes: 1_000_000 })).toBe("copy");
    expect(postableCover({ mimeType: "image/png", sizeBytes: 1_000_000 })).toBe("copy");
  });
});

describe("scheduling a cut with a cover photo", () => {
  it("puts the library photo on the draft as its cover, sends no cover frame, and needs no coverAt", async () => {
    const photo = await asset(a);
    await save(photo);
    const view = await scheduleUploadedCut(scopeOf(a), ref, { caption: "Hello", when: LATER, mode: "normal" });
    expect(view).toMatchObject({ stage: "scheduled", coverAssetId: photo });
    const { draft, links } = await draftOf(view.postId!);
    expect(draft.metaJson).not.toHaveProperty("coverAtMs");
    expect(links.map((l) => [l.slotIndex, l.role]).sort()).toEqual([[0, "primary"], [1, "cover"]]);
    expect(links.find((l) => l.role === "cover")!.assetId).toBe(photo);
  });

  it("still attaches it to a trial Reel", async () => {
    const photo = await asset(a);
    await save(photo);
    const view = await scheduleUploadedCut(scopeOf(a), ref, { caption: "Hello", when: LATER, mode: "trial-manual", coverAt: 1 });
    const { draft, links } = await draftOf(view.postId!);
    expect(draft.metaJson).not.toHaveProperty("coverAtMs");
    expect(links.find((l) => l.role === "cover")?.assetId).toBe(photo);
  });

  it("attaches no cover to a Story", async () => {
    const photo = await asset(a);
    await save(photo);
    const view = await scheduleUploadedCut(scopeOf(a), ref, { caption: "", when: LATER, mode: "story" });
    const { draft, links } = await draftOf(view.postId!);
    expect(links.map((l) => l.role)).toEqual(["primary"]);
    expect(draft.metaJson).not.toHaveProperty("coverAtMs");
  });

  it("files the library's JPEG copy as the cover when the original is not a JPEG Instagram takes", async () => {
    const photo = await asset(a, { mimeType: "image/heic", sizeBytes: 3_000_000 });
    await save(photo);
    const view = await scheduleUploadedCut(scopeOf(a), ref, { caption: "Hello", when: LATER, mode: "normal" });
    const { links } = await draftOf(view.postId!);
    const coverId = links.find((l) => l.role === "cover")!.assetId;
    expect(coverId).not.toBe(photo);
    const [made] = await db.select().from(schema.assets).where(eq(schema.assets.id, coverId));
    expect(made).toMatchObject({ kind: "image", mimeType: "image/jpeg", storageUrl: `r2://ws/${a.workspaceId}/frames/${photo}-sheet.jpg`, section: "finished_edits" });
    expect(made.tags).toEqual(["reel-cover"]);
  });

  it("refuses, writing nothing, when the photo has no copy Instagram can take", async () => {
    const photo = await asset(a, { mimeType: "image/png", sizeBytes: 20_000_000 });
    await save(photo);
    head.found = false;
    const before = (await db.select().from(schema.posts)).length;
    await expect(scheduleUploadedCut(scopeOf(a), ref, { caption: "Hello", when: LATER, mode: "normal" })).rejects.toThrow(COVER_PHOTO_NO_COPY);
    expect((await db.select().from(schema.posts)).length).toBe(before);
    expect((await storedCut()).stage).toBe("final_review");
  });

  it("without a photo still needs a cover frame and sends it as coverAtMs", async () => {
    await expect(scheduleUploadedCut(scopeOf(a), ref, { caption: "Hello", when: LATER, mode: "normal" })).rejects.toThrow(/cover frame/);
    const view = await scheduleUploadedCut(scopeOf(a), ref, { caption: "Hello", when: LATER, mode: "normal", coverAt: 1 });
    const { draft, links } = await draftOf(view.postId!);
    expect(draft.metaJson).toMatchObject({ coverAtMs: 1000 });
    expect(links.map((l) => l.role)).toEqual(["primary"]);
  });
});
