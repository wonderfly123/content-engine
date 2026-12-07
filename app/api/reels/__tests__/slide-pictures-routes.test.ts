/**
 * Adding, replacing and removing a carousel's pictures on Review and edit: POST /api/reels/slide-pictures/upload (the
 * browser's upload link), POST /api/reels/slide-pictures (add, replace, remove), the cloud `prepare` job that makes the
 * clean slide, and the signed callback landing it (or not). In-memory database; R2 and the render service are mocked
 * (a GET of a stored picture answers a small clean 1080 x 1350 JPEG).
 */
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.APP_URL = "https://app.nekter.test";
  process.env.CF_RENDER_URL = "https://render.test";
  process.env.CF_RENDER_SECRET = "render-secret";
  return { current: null as unknown };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));
const r2 = vi.hoisted(() => ({
  presignPut: vi.fn((key: string) => `https://r2.test/put/${key}`),
  presignGet: vi.fn((key: string) => `https://r2.test/get/${key}`),
  headObject: vi.fn(async (_key: string): Promise<{ size: number; contentType: string; etag: string } | null> => ({ size: 777, contentType: "image/jpeg", etag: '"e"' })),
  deleteObject: vi.fn(async (_key: string) => undefined),
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));

/** The start of a clean JPEG of this size (SOF0 only), or with an Exif segment. */
const jpeg = (width = 1080, height = 1350, exif = false) =>
  new Uint8Array([0xff, 0xd8, ...(exif ? [0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00] : []), 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda]);
const stored = vi.hoisted(() => ({ head: null as Uint8Array | null }));
const worker = vi.hoisted(() => ({
  fetch: vi.fn(async (url: string, _init?: RequestInit) => (String(url).startsWith("https://r2.test/get/") ? new Response(stored.head as BodyInit, { status: 200 }) : new Response(null, { status: 202 }))),
}));
vi.stubGlobal("fetch", worker.fetch);

import { signWorkerBody } from "@/lib/media/worker-signature";
import { POST as renderCallback } from "@/app/api/media/render/route";
import { RENDER_NOT_SET_UP } from "@/lib/media/render-worker";
import { NOT_A_LIBRARY_PICTURE } from "@/lib/reels/picture-assets";
import { PICTURES_RENDERING } from "@/lib/reels/picture-render-rules";
import { KEEP_ONE, NOT_A_PICTURE_TYPE, PICTURES_ADDING, PICTURES_FULL, PICTURES_NO_ROOM, PICTURES_NOT_IN_REVIEW, PREPARE_NEEDS_NEW_SERVICE, SLIDE_BUSY, UPLOAD_MISSING, UPLOAD_TOO_BIG } from "@/lib/reels/slide-pictures";
import { POST as acceptRoute } from "../accept/route";
import { POST as picturesRoute } from "../slide-pictures/route";
import { POST as uploadRoute } from "../slide-pictures/upload/route";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let ref: string;
const as = (user: Access | null) => { state.current = user; };
const json = (url: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const rowOf = async () => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref)))[0];
const setCut = async (over: Record<string, unknown>) => db.update(schema.reelCuts).set({ cut: { ...(await rowOf()).cut, ...over } }).where(eq(schema.reelCuts.id, ref));
const slide = (n: number) => ({ file: `slide-${String(n).padStart(2, "0")}.jpg`, key: `ws/w/p/slide-${n}.jpg`, sizeBytes: 10, mediaId: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`, width: 1080, height: 1350 });
const centre = { x: 0.5, y: 0.5 };
const link = (over: Record<string, unknown> = {}) => uploadRoute(json("/api/reels/slide-pictures/upload", { ref, contentType: "image/heic", sizeBytes: 3_000_000, ...over }));
const change = (body: Record<string, unknown>) => picturesRoute(json("/api/reels/slide-pictures", { ref, ...body }));
const uploaded = async () => ((await (await link()).json()) as { uploadId: string }).uploadId;
const accept = () => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ref, voice: "0", hook: "" })) form.set(k, v);
  return acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }));
};
const callback = (payload: unknown) => {
  const raw = JSON.stringify(payload);
  return renderCallback(new NextRequest("http://localhost/api/media/render", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-nekter-signature": signWorkerBody("render-secret", raw) } }));
};
const jobs = () => worker.fetch.mock.calls.filter((c) => c[0] === "https://render.test").map((c) => JSON.parse(c[1]!.body as string) as Record<string, any>);
const lastJob = () => jobs().at(-1)!;
const made = (jobId: string, over: Record<string, unknown> = {}) => callback({ jobId, kind: "prepare", ok: true, pictures: [{ sizeBytes: 777, width: 1080, height: 1350 }], computeSeconds: 1, ...over });
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;
const files = async () => (await rowOf()).cut.slides!.map((s) => s.file);
async function libraryAsset(s: Seeded, over: Record<string, unknown> = {}): Promise<string> {
  const [row] = await db.insert(schema.assets).values({ brandId: s.brandId, kind: "image", label: "Party photo", storageUrl: `r2://ws/${s.workspaceId}/library/party.heic`, ...over }).returning({ id: schema.assets.id });
  return row.id;
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const all = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${all} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  ref = await seedReelCut(db, a, "Alpha");
  await seedReelCut(db, b, "Beta");
  await setCut({ kind: "carousel", stage: "cut_review", seconds: 0, slides: [1, 2, 3].map(slide), preview: slide(1).key, final: slide(1).key, mediaId: slide(1).mediaId, thumb: { key: "ws/w/p/thumb.jpg", mediaId: "00000000-0000-4000-8000-000000000199" } });
  as(a.user);
  vi.clearAllMocks();
  stored.head = jpeg();
});

describe("POST /api/reels/slide-pictures/upload", () => {
  it("gives a link to a key built from the row and remembers the upload on it", async () => {
    const res = await link();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { uploadId: string; uploadUrl: string; uploadHeaders: Record<string, string> };
    expect(body.uploadHeaders).toEqual({ "Content-Type": "image/heic" });
    const [upload] = (await rowOf()).cut.pictureUploads!;
    expect(upload).toMatchObject({ id: body.uploadId, sizeBytes: 3_000_000, contentType: "image/heic", by: a.user.userId });
    expect(upload.key).toBe(`ws/${a.workspaceId}/reels/${ref}/incoming-${body.uploadId}.heic`);
    expect(body.uploadUrl).toBe(`https://r2.test/put/${upload.key}`);
  });

  it("refuses other types, empty or oversized files, a full organization, and other stages", async () => {
    expect(await errorOf(await link({ contentType: "image/gif" }))).toBe(NOT_A_PICTURE_TYPE);
    expect(await errorOf(await link({ contentType: "image/svg+xml" }))).toBe(NOT_A_PICTURE_TYPE);
    expect(await errorOf(await link({ sizeBytes: 51 * 1024 * 1024 }))).toBe(UPLOAD_TOO_BIG);
    expect((await link({ sizeBytes: 0 })).status).toBe(400);
    expect((await link({ key: "ws/x" })).status).toBe(400);
    await db.update(schema.workspaces).set({ storageLimitBytes: 1000 }).where(eq(schema.workspaces.id, a.workspaceId));
    expect(await errorOf(await link())).toBe(PICTURES_NO_ROOM);
    await db.update(schema.workspaces).set({ storageLimitBytes: null }).where(eq(schema.workspaces.id, a.workspaceId));
    await setCut({ stage: "final_review" });
    expect(await errorOf(await link())).toBe(PICTURES_NOT_IN_REVIEW);
    expect((await rowOf()).cut.pictureUploads).toBeUndefined();
  });

  it("refuses a Viewer (403) and another organization (404)", async () => {
    await db.update(schema.workspaceMembers).set({ role: "viewer" }).where(eq(schema.workspaceMembers.userId, a.user.userId));
    expect((await link()).status).toBe(403);
    expect((await change({ action: "remove", file: "slide-02.jpg" })).status).toBe(403);
    as(b.user);
    expect((await link()).status).toBe(404);
    expect((await change({ action: "remove", file: "slide-02.jpg" })).status).toBe(404);
    expect(await files()).toEqual(["slide-01.jpg", "slide-02.jpg", "slide-03.jpg"]);
  });
});

describe("adding a picture", () => {
  it("sends a prepare job from the upload, then lands the clean slide at the end", async () => {
    const uploadId = await uploaded();
    const uploadKey = (await rowOf()).cut.pictureUploads![0].key;
    const res = await change({ action: "add", source: { upload: uploadId }, focus: { x: 0.3, y: 0.6 } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; cut: { preparing: unknown[] } };
    const job = lastJob();
    expect(job).toMatchObject({ kind: "prepare", jobId: body.id, width: 1080, height: 1350, focus: { x: 0.3, y: 0.6 }, source: { url: `https://r2.test/get/${uploadKey}` }, callbackUrl: "https://app.nekter.test/api/media/render" });
    expect(body.cut.preparing).toEqual([{ id: body.id, action: "add", file: "slide-04.jpg", at: 3, since: expect.any(String) }]);
    let row = await rowOf();
    expect(row.cut.pictureUploads).toBeUndefined();
    const key = row.cut.slidePrepares![0].key;
    expect(key).toBe(`ws/${a.workspaceId}/reels/${ref}/v1-${body.id}/slide-04.jpg`);
    expect(job.output).toEqual({ url: `https://r2.test/put/${key}`, contentType: "image/jpeg" });
    // Accept waits for it.
    expect(await errorOf(await accept())).toBe(PICTURES_ADDING);

    expect((await (await made(job.jobId)).json()) as unknown).toMatchObject({ applied: true, added: true });
    row = await rowOf();
    expect(row.cut.slides!.map((s) => s.file)).toEqual(["slide-01.jpg", "slide-02.jpg", "slide-03.jpg", "slide-04.jpg"]);
    expect(row.cut.slides![3]).toMatchObject({ key, sizeBytes: 777, width: 1080, height: 1350 });
    expect(row.cut.slidePrepares).toBeUndefined();
    expect(row.cut.preview).toBe(slide(1).key);
    const [media] = await db.select().from(schema.mediaObjects).where(eq(schema.mediaObjects.r2Key, key));
    expect(media).toMatchObject({ workspaceId: a.workspaceId, sizeBytes: 777, kind: "preview" });
    expect(row.cut.slides![3].mediaId).toBe(media.id);
    expect(r2.deleteObject).toHaveBeenCalledWith(uploadKey);
    // A repeat is ignored.
    expect(await (await made(job.jobId)).json()).toMatchObject({ applied: false });
  });

  it("an image post becomes a carousel; a new first picture moves the cover", async () => {
    await setCut({ kind: "image", slides: [slide(1)] });
    await change({ action: "add", at: 0, source: { upload: await uploaded() }, focus: centre });
    const job = lastJob();
    await made(job.jobId);
    const row = await rowOf();
    expect(row.cut.kind).toBe("carousel");
    expect(row.cut.slides!.map((s) => s.file)).toEqual(["slide-02.jpg", "slide-01.jpg"]);
    expect(row.cut).toMatchObject({ preview: row.cut.slides![0].key, final: row.cut.slides![0].key, mediaId: row.cut.slides![0].mediaId, thumb: { key: row.cut.slides![0].key } });
  });

  it("takes a library picture of the same brand only", async () => {
    const mine = await libraryAsset(a);
    expect((await change({ action: "add", source: { asset: mine }, focus: centre })).status).toBe(200);
    expect(lastJob().source.url).toBe(`https://r2.test/get/ws/${a.workspaceId}/library/party.heic`);
    expect((await rowOf()).cut.slidePrepares![0]).toMatchObject({ assetId: mine });
    for (const id of [await libraryAsset(b), await libraryAsset(a, { kind: "video" }), await libraryAsset(a, { archived: true }), await libraryAsset(a, { storageUrl: `r2://ws/${b.workspaceId}/library/x.jpg` })]) {
      expect(await errorOf(await change({ action: "add", source: { asset: id }, focus: centre }))).toBe(NOT_A_LIBRARY_PICTURE);
    }
    expect((await rowOf()).cut.slidePrepares).toHaveLength(1);
  });

  it("refuses a missing or unknown upload, bad bodies, a full carousel and a full organization", async () => {
    const uploadId = await uploaded();
    r2.headObject.mockResolvedValueOnce(null);
    expect(await errorOf(await change({ action: "add", source: { upload: uploadId }, focus: centre }))).toBe(UPLOAD_MISSING);
    r2.headObject.mockResolvedValueOnce({ size: 60 * 1024 * 1024, contentType: "image/heic", etag: '"e"' });
    expect(await errorOf(await change({ action: "add", source: { upload: uploadId }, focus: centre }))).toBe(UPLOAD_TOO_BIG);
    expect(await errorOf(await change({ action: "add", source: { upload: "00000000-0000-4000-8000-0000000000cc" }, focus: centre }))).toBe(UPLOAD_MISSING);
    for (const body of [
      { action: "add", source: { key: "ws/x/y.jpg" }, focus: centre },
      { action: "add", source: { upload: uploadId }, focus: { x: 2, y: 0.5 } },
      { action: "add", source: { upload: uploadId, asset: uploadId }, focus: centre },
      { action: "replace", file: "../slide-01.jpg", source: { upload: uploadId }, focus: centre },
      { action: "remove", file: "slide-01.jpg", extra: 1 },
      { action: "swap", file: "slide-01.jpg" },
    ]) expect((await change(body)).status).toBe(400);
    expect(jobs()).toHaveLength(0);

    await setCut({ slides: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(slide) });
    expect((await change({ action: "add", source: { upload: uploadId }, focus: centre })).status).toBe(200);
    expect(lastJob().output.url).toMatch(/slide-10\.jpg$/);
    expect(await errorOf(await change({ action: "add", source: { upload: await uploaded() }, focus: centre }))).toBe(PICTURES_FULL);

    await setCut({ slides: [1, 2].map(slide), slidePrepares: undefined });
    await db.update(schema.workspaces).set({ storageLimitBytes: 1000 }).where(eq(schema.workspaces.id, a.workspaceId));
    expect(await errorOf(await change({ action: "add", source: { asset: await libraryAsset(a) }, focus: centre }))).toBe(PICTURES_NO_ROOM);
  });

  it("only in Review and edit, and not while the text is going on the pictures", async () => {
    const asset = await libraryAsset(a);
    await setCut({ pictureRender: { jobId: "00000000-0000-4000-8000-0000000000aa", requestedAt: new Date().toISOString(), by: a.user.userId, slides: [] } });
    expect(await errorOf(await change({ action: "add", source: { asset }, focus: centre }))).toBe(PICTURES_RENDERING);
    expect(await errorOf(await change({ action: "remove", file: "slide-02.jpg" }))).toBe(PICTURES_RENDERING);
    await setCut({ pictureRender: null, stage: "final_review" });
    expect(await errorOf(await change({ action: "add", source: { asset }, focus: centre }))).toBe(PICTURES_NOT_IN_REVIEW);
    expect(jobs()).toHaveLength(0);
  });

  it("an old render service or none: a plain sentence, nothing left waiting, the upload still usable", async () => {
    const uploadId = await uploaded();
    worker.fetch.mockResolvedValueOnce(new Response('"output" needs an https "url" and "contentType" video/mp4.', { status: 400 }));
    expect(await errorOf(await change({ action: "add", source: { upload: uploadId }, focus: centre }))).toBe(PREPARE_NEEDS_NEW_SERVICE);
    let row = await rowOf();
    expect(row.cut.slidePrepares).toBeUndefined();
    expect(row.cut.pictureUploads?.map((u) => u.id)).toEqual([uploadId]);
    worker.fetch.mockResolvedValueOnce(new Response('"kind" must be "render", "proxy", "transcribe" or "pictures".', { status: 400 }));
    expect(await errorOf(await change({ action: "add", source: { upload: uploadId }, focus: centre }))).toBe(PREPARE_NEEDS_NEW_SERVICE);
    const url = process.env.CF_RENDER_URL;
    delete process.env.CF_RENDER_URL;
    try {
      expect(await errorOf(await change({ action: "add", source: { upload: uploadId }, focus: centre }))).toBe(RENDER_NOT_SET_UP);
    } finally {
      process.env.CF_RENDER_URL = url;
    }
    row = await rowOf();
    expect(row.cut.slides).toHaveLength(3);
  });

  it("a failed job or a bad file drops the new slide with a plain sentence and changes nothing else", async () => {
    const before = (await rowOf()).cut.slides;
    await change({ action: "add", source: { upload: await uploaded() }, focus: centre });
    await callback({ jobId: lastJob().jobId, kind: "prepare", ok: false, error: "The picture is not a JPEG, PNG, HEIC or WebP file." });
    let row = await rowOf();
    expect(row.cut.slides).toEqual(before);
    expect(row.cut.slidePrepares).toBeUndefined();
    expect(row.cut.lastSlidePrepare).toMatchObject({ ok: false, error: "The picture could not be added (The picture is not a JPEG, PNG, HEIC or WebP file)." });
    expect(r2.deleteObject).toHaveBeenCalledTimes(1);

    for (const [setup, expected] of [
      [() => { stored.head = jpeg(1080, 1350, true); }, "The new picture still carried metadata, so it was not used."],
      [() => { stored.head = jpeg(1080, 1080); }, "The new picture did not arrive whole."],
      [() => { r2.headObject.mockResolvedValueOnce({ size: 5, contentType: "image/jpeg", etag: '"e"' }); }, "The new picture did not arrive whole."],
    ] as const) {
      stored.head = jpeg();
      await change({ action: "add", source: { asset: await libraryAsset(a) }, focus: centre });
      setup();
      await made(lastJob().jobId);
      row = await rowOf();
      expect(row.cut.slides).toEqual(before);
      expect(row.cut.lastSlidePrepare?.error).toBe(expected);
    }
    const keys = (await db.select({ key: schema.mediaObjects.r2Key }).from(schema.mediaObjects)).map((m) => m.key);
    expect(keys.filter((k) => k.endsWith(".jpg") && k.includes(`/reels/${ref}/`))).toEqual([]);
  });
});

describe("replacing and removing a picture", () => {
  it("a replacement keeps the slide's name and text, drops its burned copy, and Accept burns it again", async () => {
    const text = { text: "Save this", x: 50, y: 20, size: 7, width: 80, color: "white" };
    const burned = { key: "ws/w/p/burned-2.jpg", sizeBytes: 9, mediaId: null, text, from: slide(2).key };
    await setCut({ slides: [slide(1), { ...slide(2), burned }, slide(3)], slideText: { "slide-02.jpg": text } });
    await change({ action: "replace", file: "slide-02.jpg", source: { upload: await uploaded() }, focus: centre });
    expect((await rowOf()).cut.slidePrepares![0]).toMatchObject({ action: "replace", file: "slide-02.jpg", at: 1 });
    expect(await errorOf(await change({ action: "replace", file: "slide-02.jpg", source: { upload: await uploaded() }, focus: centre }))).toBe(SLIDE_BUSY);
    expect(await errorOf(await change({ action: "remove", file: "slide-02.jpg" }))).toBe(SLIDE_BUSY);
    await made(jobs()[0].jobId);
    const row = await rowOf();
    expect(row.cut.slides!.map((s) => s.file)).toEqual(["slide-01.jpg", "slide-02.jpg", "slide-03.jpg"]);
    expect(row.cut.slides![1].key).not.toBe(slide(2).key);
    expect(row.cut.slides![1].burned).toBeUndefined();
    expect(row.cut.slideText).toEqual({ "slide-02.jpg": text });

    expect((await accept()).status).toBe(200);
    const burn = lastJob();
    expect(burn).toMatchObject({ kind: "pictures" });
    expect(burn.slides).toHaveLength(1);
    expect(burn.slides[0].url).toBe(`https://r2.test/get/${row.cut.slides![1].key}`);
  });

  it("removes a picture and its text; the kind and cover follow; the last one stays", async () => {
    await setCut({ slides: [1, 2].map(slide), slideText: { "slide-01.jpg": { text: "First", x: 50, y: 20, size: 7, width: 80, color: "white" } } });
    const res = await change({ action: "remove", file: "slide-01.jpg" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { cut: { kind: string; slides: string[] } }).cut).toMatchObject({ kind: "image", slides: ["slide-02.jpg"] });
    const row = await rowOf();
    expect(row.cut.slideText).toBeUndefined();
    expect(row.cut).toMatchObject({ kind: "image", preview: slide(2).key, final: slide(2).key, mediaId: slide(2).mediaId, thumb: { key: slide(2).key } });
    expect(await errorOf(await change({ action: "remove", file: "slide-02.jpg" }))).toBe(KEEP_ONE);
    expect((await change({ action: "remove", file: "slide-05.jpg" })).status).toBe(400);
  });
});
