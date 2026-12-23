/**
 * Zoom on a carousel's slides: POST /api/reels/slide-frame (set, clear and its rules), Accept sending the `crop` to the
 * cloud "pictures" render (alone or with text), the signed callback landing it (or refusing a service that did not zoom),
 * and a zoom going stale when it changes. In-memory database; R2 and the render service are mocked.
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
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));
const worker = vi.hoisted(() => ({ fetch: vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 202 })) }));
vi.stubGlobal("fetch", worker.fetch);

import { signWorkerBody } from "@/lib/media/worker-signature";
import { POST as renderCallback } from "@/app/api/media/render/route";
import { PICTURES_FIT_NEEDS_NEW_SERVICE, PICTURES_FRAME_NEEDS_NEW_SERVICE, PICTURES_RENDERING, PICTURES_STORY_NEEDS_NEW_SERVICE } from "@/lib/reels/picture-render-rules";
import { POST as acceptRoute } from "../accept/route";
import { GET as mediaRoute } from "../media/route";
import { POST as picturesRoute } from "../slide-pictures/route";
import { POST as slideFrameRoute } from "../slide-frame/route";
import { POST as slideTextRoute } from "../slide-text/route";
import { POST as slidesRoute } from "../slides/route";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let ref: string;
const as = (user: Access | null) => { state.current = user; };
const json = (url: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const rowOf = async () => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref)))[0];
const setCut = async (over: Record<string, unknown>) => db.update(schema.reelCuts).set({ cut: { ...(await rowOf()).cut, ...over } }).where(eq(schema.reelCuts.id, ref));
const slide = (n: number) => ({ file: `slide-0${n}.jpg`, key: `ws/w/p/slide-0${n}.jpg`, sizeBytes: 10, mediaId: `00000000-0000-4000-8000-00000000010${n}`, width: 1080, height: 1350 });
const block = (text: string, over: Record<string, unknown> = {}) => ({ text, x: 50, y: 20, size: 7, width: 80, color: "white", ...over });
const setText = (file: string, b: unknown, id = ref) => slideTextRoute(json("/api/reels/slide-text", { ref: id, file, block: b }));
const frame = (zoom = 2, over: Record<string, unknown> = {}) => ({ zoom, x: 0.5, y: 0.5, ...over });
const setFrame = (file: string, f: unknown, id = ref) => slideFrameRoute(json("/api/reels/slide-frame", { ref: id, file, frame: f }));
const pic = (extra: Record<string, unknown> = {}) => ({ sizeBytes: 777, width: 1080, height: 1350, ...extra });
const accept = () => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ref, voice: "0", hook: "" })) form.set(k, v);
  return acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }));
};
const callback = (payload: unknown) => {
  const raw = JSON.stringify(payload);
  return renderCallback(new NextRequest("http://localhost/api/media/render", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-nekter-signature": signWorkerBody("render-secret", raw) } }));
};
const lastJob = () => JSON.parse(worker.fetch.mock.calls.at(-1)![1]!.body as string) as Record<string, any>;
const served = async (file: string, clean = false) =>
  (await mediaRoute(new NextRequest(`http://localhost/api/reels/media?ref=${ref}&file=${file}${clean ? "&clean=1" : ""}`))).headers.get("location");
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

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
});

describe("POST /api/reels/slide-frame", () => {
  it("sets a slide's frame (numbers clamped, saved as the view gives it), and clears it again", async () => {
    const res = await setFrame("slide-02.jpg", frame(9, { x: -1, y: 4 }));
    expect(res.status).toBe(200);
    const saved = { zoom: 3, x: 0.1667, y: 0.8333 };
    expect(((await res.json()) as { cut: { slideFrame: unknown } }).cut.slideFrame).toEqual({ "slide-02.jpg": saved });
    expect((await rowOf()).cut.slideFrame).toEqual({ "slide-02.jpg": saved });
    expect((await setFrame("slide-02.jpg", null)).status).toBe(200);
    expect((await rowOf()).cut.slideFrame).toBeUndefined();
    // Zoom 1 is no frame.
    expect((await setFrame("slide-01.jpg", frame(2))).status).toBe(200);
    expect((await setFrame("slide-01.jpg", frame(1))).status).toBe(200);
    expect((await rowOf()).cut.slideFrame).toBeUndefined();
  });

  it("refuses bad input with 400 and changes nothing", async () => {
    for (const body of [
      { file: "slide-09.jpg", frame: frame() },
      { file: "../slide-01.jpg", frame: frame() },
      { file: "slide-01.jpg", frame: { ...frame(), extra: 1 } },
      { file: "slide-01.jpg", frame: { zoom: "2", x: 0.5, y: 0.5 } },
      { file: "slide-01.jpg", frame: { zoom: 2, x: 0.5 } },
      { file: "slide-01.jpg" },
    ]) {
      expect((await slideFrameRoute(json("/api/reels/slide-frame", { ref, ...body }))).status).toBe(400);
    }
    expect((await rowOf()).cut.slideFrame).toBeUndefined();
  });

  it("only in Review and edit, never on a video, and not while the pictures are rendered", async () => {
    await setCut({ stage: "final_review" });
    expect(await errorOf(await setFrame("slide-01.jpg", frame()))).toBe("This cut is not waiting for review.");
    await setCut({ stage: "cut_review", pictureRender: { jobId: "00000000-0000-4000-8000-0000000000aa", requestedAt: new Date().toISOString(), by: a.user.userId, slides: [] } });
    expect(await errorOf(await setFrame("slide-01.jpg", frame()))).toBe(PICTURES_RENDERING);
    await setCut({ pictureRender: null, slides: [slide(1)] });
    expect((await setFrame("slide-02.jpg", frame())).status).toBe(400);
    await setCut({ pictureRender: null, kind: undefined, slides: undefined });
    expect((await setFrame("slide-01.jpg", frame())).status).toBe(400);
  });

  it("refuses a Viewer (403) and another workspace (404)", async () => {
    await db.update(schema.workspaceMembers).set({ role: "viewer" }).where(eq(schema.workspaceMembers.userId, a.user.userId));
    expect((await setFrame("slide-01.jpg", frame())).status).toBe(403);
    as(b.user);
    expect((await setFrame("slide-01.jpg", frame())).status).toBe(404);
    expect((await rowOf()).cut.slideFrame).toBeUndefined();
  });

  it("a zoom stays with its picture through a reorder, and goes when the slide is removed", async () => {
    await setFrame("slide-02.jpg", frame(2));
    expect((await slidesRoute(json("/api/reels/slides", { ref, order: ["slide-03.jpg", "slide-01.jpg", "slide-02.jpg"] }))).status).toBe(200);
    expect((await rowOf()).cut.slideFrame).toEqual({ "slide-02.jpg": frame(2) });
    expect((await picturesRoute(json("/api/reels/slide-pictures", { ref, action: "remove", file: "slide-02.jpg" }))).status).toBe(200);
    expect((await rowOf()).cut.slideFrame).toBeUndefined();
  });
});

describe("Accept with a zoom on the slides", () => {
  it("a zoom alone starts a pictures render with a crop and no text, then lands a copy that records the zoom", async () => {
    await setFrame("slide-02.jpg", frame(2, { x: 0.4 }));
    const res = await accept();
    expect(res.status).toBe(200);
    const job = lastJob();
    expect(job.slides).toHaveLength(1);
    expect(job.slides[0]).toMatchObject({ url: `https://r2.test/get/${slide(2).key}`, crop: { zoom: 2, x: 0.4, y: 0.5 }, output: { contentType: "image/jpeg" } });
    expect("text" in job.slides[0]).toBe(false);
    expect((await rowOf()).cut.pictureRender!.slides[0]).toMatchObject({ file: "slide-02.jpg", frame: { zoom: 2, x: 0.4, y: 0.5 } });
    expect((await callback({ jobId: job.jobId, kind: "pictures", ok: true, pictures: [pic({ cropped: true })], computeSeconds: 1 })).status).toBe(200);
    const row = await rowOf();
    expect(row.cut.stage).toBe("final_review");
    expect(row.cut.slides![1].burned).toMatchObject({ frame: { zoom: 2, x: 0.4, y: 0.5 }, from: slide(2).key });
    expect(row.cut.slides![1].burned!.text).toBeUndefined();
    expect(await served("slide-02.jpg")).toBe(`https://r2.test/get/${row.cut.slides![1].burned!.key}`);
    expect(await served("slide-02.jpg", true)).toBe(`https://r2.test/get/${slide(2).key}`);
  });

  it("text and a zoom on one slide go in one job; a slide with neither is not sent", async () => {
    await setText("slide-01.jpg", block("Hook"));
    await setFrame("slide-01.jpg", frame(1.5));
    await accept();
    const job = lastJob();
    expect(job.slides).toHaveLength(1);
    expect(job.slides[0]).toMatchObject({ text: { value: "Hook" }, crop: { zoom: 1.5, x: 0.5, y: 0.5 } });
  });

  it("with no text and no zoom it still goes straight to Final review", async () => {
    await setFrame("slide-01.jpg", frame(2));
    await setFrame("slide-01.jpg", null);
    expect((await accept()).status).toBe(200);
    expect((await rowOf()).cut.stage).toBe("final_review");
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it("a changed zoom makes the burned copy stale: Accept burns again, and a removed zoom takes the copy off", async () => {
    await setFrame("slide-01.jpg", frame(2));
    await accept();
    await callback({ jobId: lastJob().jobId, kind: "pictures", ok: true, pictures: [pic({ cropped: true })], computeSeconds: 1 });
    expect((await rowOf()).cut.slides![0].burned).toBeDefined();
    // Sent back to Review and edit: nothing changed, nothing to burn.
    await setCut({ stage: "cut_review" });
    worker.fetch.mockClear();
    expect((await accept()).status).toBe(200);
    expect(worker.fetch).not.toHaveBeenCalled();
    await setCut({ stage: "cut_review" });
    await setFrame("slide-01.jpg", frame(2, { y: 0.7 }));
    await accept();
    expect(worker.fetch).toHaveBeenCalledTimes(1);
    expect(lastJob().slides[0].crop).toMatchObject({ zoom: 2, y: 0.7 });
    await callback({ jobId: lastJob().jobId, kind: "pictures", ok: true, pictures: [pic({ cropped: true })], computeSeconds: 1 });
    await setCut({ stage: "cut_review" });
    await setFrame("slide-01.jpg", null);
    expect((await accept()).status).toBe(200);
    const row = await rowOf();
    expect(row.cut.slides![0].burned).toBeUndefined();
    expect(row.cut.preview).toBe(slide(1).key);
  });

  it("a render service from before the zoom: refused with a plain sentence, whichever way it answers, and nothing lands", async () => {
    // It still wanted text on every slide.
    worker.fetch.mockResolvedValueOnce(new Response('Picture 1 needs "text" with "value", "x" and "y".', { status: 400 }));
    await setFrame("slide-01.jpg", frame(2));
    const refused = await accept();
    expect(refused.status).toBe(400);
    expect(await errorOf(refused)).toBe(PICTURES_FRAME_NEEDS_NEW_SERVICE);
    expect((await rowOf()).cut.pictureRender ?? null).toBeNull();

    // It took a slide that has text, dropped the crop and answered without `cropped`.
    await setText("slide-01.jpg", block("Hook"));
    expect((await accept()).status).toBe(200);
    const job = lastJob();
    await callback({ jobId: job.jobId, kind: "pictures", ok: true, pictures: [pic()], computeSeconds: 1 });
    const row = await rowOf();
    expect(row.cut.stage).toBe("cut_review");
    expect(row.cut.slides!.every((s) => !s.burned)).toBe(true);
    expect(row.cut.lastPictureRender).toMatchObject({ ok: false, error: PICTURES_FRAME_NEEDS_NEW_SERVICE });
  });
});

describe("a photo Story", () => {
  it("renders at 1920, and a render service from before Stories is refused in plain words", async () => {
    await setCut({ kind: "image", slides: [slide(1)].map((s) => ({ ...s, height: 1920 })), postFrame: { width: 1080, height: 1920 }, preview: slide(1).key, final: slide(1).key });
    await setText("slide-01.jpg", block("Hook"));
    worker.fetch.mockResolvedValueOnce(new Response('"height" must be a whole number of pixels from 566 to 1350.', { status: 400 }));
    const refused = await accept();
    expect(await errorOf(refused)).toBe(PICTURES_STORY_NEEDS_NEW_SERVICE);
    expect((await rowOf()).cut.pictureRender ?? null).toBeNull();

    expect((await accept()).status).toBe(200);
    expect(lastJob().height).toBe(1920);
  });
});

describe("a whole picture of another shape", () => {
  const wide = { ...slide(2), width: 2400, height: 1350 };
  beforeEach(async () => { await setCut({ postFrame: { width: 1080, height: 1350 }, slides: [slide(1), wide, slide(3)] }); });

  it("a move at zoom 1 is kept on a picture with room to move, and not on one that fills the frame", async () => {
    expect((await setFrame("slide-02.jpg", frame(1, { x: 0.1, y: 0.9 }))).status).toBe(200);
    expect((await setFrame("slide-01.jpg", frame(1, { x: 0.1 }))).status).toBe(200);
    expect((await rowOf()).cut.slideFrame).toEqual({ "slide-02.jpg": { zoom: 1, x: 0.225, y: 0.5 } });
  });

  it("Accept cuts it to the frame with its picture size; the copy lands only from a service that says it fitted", async () => {
    await setFrame("slide-02.jpg", frame(1, { x: 0.7 }));
    expect((await accept()).status).toBe(200);
    const job = lastJob();
    expect(job.height).toBe(1350);
    expect(job.slides).toHaveLength(1);
    expect(job.slides[0]).toMatchObject({ url: `https://r2.test/get/${wide.key}`, crop: { zoom: 1, x: 0.7, y: 0.5 }, picture: { width: 2400, height: 1350 } });
    // A service from before whole pictures answers without `fitted`: nothing lands.
    await callback({ jobId: job.jobId, kind: "pictures", ok: true, pictures: [pic({ cropped: true })], computeSeconds: 1 });
    let row = await rowOf();
    expect(row.cut.stage).toBe("cut_review");
    expect(row.cut.lastPictureRender).toMatchObject({ ok: false, error: PICTURES_FIT_NEEDS_NEW_SERVICE });
    await accept();
    await callback({ jobId: lastJob().jobId, kind: "pictures", ok: true, pictures: [pic({ cropped: true, fitted: true })], computeSeconds: 1 });
    row = await rowOf();
    expect(row.cut.stage).toBe("final_review");
    expect(await served("slide-02.jpg")).toBe(`https://r2.test/get/${row.cut.slides![1].burned!.key}`);
    expect(await served("slide-02.jpg", true)).toBe(`https://r2.test/get/${wide.key}`);
  });
});
