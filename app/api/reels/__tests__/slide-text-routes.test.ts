/**
 * Text on a carousel's slides: POST /api/reels/slide-text (set, clear and its rules), Accept starting the cloud
 * "pictures" render, the signed callback landing it (or not), and what is served and posted afterwards. The clean
 * pictures stay the source; the burned copies follow their picture through a reorder. In-memory database; R2 and the
 * render service are mocked.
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
import { PICTURES_NEED_NEW_SERVICE, PICTURES_RENDERING } from "@/lib/reels/picture-render-rules";
import { POST as acceptRoute } from "../accept/route";
import { GET as mediaRoute } from "../media/route";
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

describe("POST /api/reels/slide-text", () => {
  it("sets a slide's text (numbers clamped) and clears it again", async () => {
    const res = await setText("slide-02.jpg", block("  Day one\r\nof the build ", { x: 200, y: -5, size: 99, width: 10 }));
    expect(res.status).toBe(200);
    const saved = { text: "Day one\nof the build", x: 90, y: 5, size: 14, width: 30, color: "white" };
    expect(((await res.json()) as { cut: { slideText: unknown } }).cut.slideText).toEqual({ "slide-02.jpg": saved });
    expect((await rowOf()).cut.slideText).toEqual({ "slide-02.jpg": saved });
    expect((await setText("slide-02.jpg", null)).status).toBe(200);
    expect((await rowOf()).cut.slideText).toBeUndefined();
    // Empty words are no text.
    expect((await setText("slide-01.jpg", block("   "))).status).toBe(200);
    expect((await rowOf()).cut.slideText).toBeUndefined();
  });

  it("refuses bad input with 400 and changes nothing", async () => {
    for (const body of [
      { file: "slide-09.jpg", block: block("x") },
      { file: "../slide-01.jpg", block: block("x") },
      { file: "slide-01.jpg", block: block("x", { color: "#ff0000" }) },
      { file: "slide-01.jpg", block: block("x".repeat(121)) },
      { file: "slide-01.jpg", block: block("a\u0007b") },
      { file: "slide-01.jpg", block: { ...block("x"), extra: 1 } },
      { file: "slide-01.jpg" },
    ]) {
      expect((await slideTextRoute(json("/api/reels/slide-text", { ref, ...body }))).status).toBe(400);
    }
    expect((await rowOf()).cut.slideText).toBeUndefined();
  });

  it("only in Review and edit, never on a video, and not while the text is going on", async () => {
    await setCut({ stage: "final_review" });
    expect(await errorOf(await setText("slide-01.jpg", block("x")))).toBe("This cut is not waiting for review.");
    await setCut({ stage: "cut_review", pictureRender: { jobId: "00000000-0000-4000-8000-0000000000aa", requestedAt: new Date().toISOString(), by: a.user.userId, slides: [] } });
    expect(await errorOf(await setText("slide-01.jpg", block("x")))).toBe(PICTURES_RENDERING);
    await setCut({ pictureRender: null, kind: undefined, slides: undefined });
    expect((await setText("slide-01.jpg", block("x"))).status).toBe(400);
  });

  it("refuses a Viewer (403) and another workspace (404)", async () => {
    await db.update(schema.workspaceMembers).set({ role: "viewer" }).where(eq(schema.workspaceMembers.userId, a.user.userId));
    expect((await setText("slide-01.jpg", block("x"))).status).toBe(403);
    as(b.user);
    expect((await setText("slide-01.jpg", block("x"))).status).toBe(404);
    expect((await rowOf()).cut.slideText).toBeUndefined();
  });
});

describe("Accept with text on the slides", () => {
  it("without text it goes straight to Final review and sends no job", async () => {
    expect((await accept()).status).toBe(200);
    expect((await rowOf()).cut.stage).toBe("final_review");
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it("starts a pictures render from the clean slides, stays in review, then lands the copies and moves on", async () => {
    await setText("slide-01.jpg", block("Hook line"));
    await setText("slide-03.jpg", block("Save this", { color: "yellow" }));
    const res = await accept();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { cut: { rendering: string | null } }).cut.rendering).toBeTruthy();
    const job = lastJob();
    expect(worker.fetch.mock.calls.at(-1)![0]).toBe("https://render.test");
    expect(job).toMatchObject({ kind: "pictures", height: 1350, callbackUrl: "https://app.nekter.test/api/media/render" });
    expect(job.slides).toHaveLength(2);
    expect(job.slides[0]).toMatchObject({ url: `https://r2.test/get/${slide(1).key}`, text: { value: "Hook line", x: 50, y: 20, sizePct: 7, widthPct: 80 }, output: { contentType: "image/jpeg" } });
    expect(job.slides[0].text.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(job.slides[1].url).toBe(`https://r2.test/get/${slide(3).key}`);
    let row = await rowOf();
    expect(row.cut.stage).toBe("cut_review");
    const keys = row.cut.pictureRender!.slides.map((s) => s.key);
    expect(job.slides[0].output.url).toBe(`https://r2.test/put/${keys[0]}`);
    expect(keys.every((k) => k !== slide(1).key && k !== slide(3).key)).toBe(true);

    const landed = await callback({ jobId: job.jobId, kind: "pictures", ok: true, pictures: [{ sizeBytes: 777, width: 1080, height: 1350 }, { sizeBytes: 777, width: 1080, height: 1350 }], computeSeconds: 4 });
    expect(landed.status).toBe(200);
    row = await rowOf();
    expect(row.cut.stage).toBe("final_review");
    expect(row.cut.pictureRender ?? null).toBeNull();
    const [one, two, three] = row.cut.slides!;
    expect(one.key).toBe(slide(1).key);
    expect(one.burned).toMatchObject({ key: keys[0], sizeBytes: 777 });
    expect(two.burned).toBeUndefined();
    expect(three.burned).toMatchObject({ key: keys[1] });
    // Cover, list picture and the posted file are the copies; the clean pictures stay.
    expect(row.cut).toMatchObject({ preview: keys[0], final: keys[0], mediaId: one.burned!.mediaId, thumb: { key: keys[0] } });
    expect(await served("slide-01.jpg")).toBe(`https://r2.test/get/${keys[0]}`);
    expect(await served("slide-01.jpg", true)).toBe(`https://r2.test/get/${slide(1).key}`);
    expect(await served("slide-02.jpg")).toBe(`https://r2.test/get/${slide(2).key}`);
    const media = await db.select().from(schema.mediaObjects).where(eq(schema.mediaObjects.r2Key, keys[1]));
    expect(media).toHaveLength(1);

    // A repeat of the callback is ignored.
    expect(await (await callback({ jobId: job.jobId, kind: "pictures", ok: true, pictures: [{ sizeBytes: 777, width: 1080, height: 1350 }, { sizeBytes: 777, width: 1080, height: 1350 }], computeSeconds: 4 })).json()).toMatchObject({ applied: false });

    // Reordered in Final review: the copies and the text stay with their picture, and the cover follows slide 1.
    expect((await slidesRoute(json("/api/reels/slides", { ref, order: ["slide-03.jpg", "slide-01.jpg", "slide-02.jpg"] }))).status).toBe(200);
    row = await rowOf();
    expect(row.cut.slides!.map((s) => [s.file, s.burned?.key ?? null])).toEqual([["slide-03.jpg", keys[1]], ["slide-01.jpg", keys[0]], ["slide-02.jpg", null]]);
    expect(row.cut.slideText!["slide-03.jpg"].text).toBe("Save this");
    expect(row.cut).toMatchObject({ preview: keys[1], thumb: { key: keys[1] } });
  });

  it("a failed render keeps the cut in review with a plain sentence, and a wrong size counts as failed", async () => {
    await setText("slide-02.jpg", block("Middle"));
    await accept();
    const first = lastJob();
    expect((await callback({ jobId: first.jobId, kind: "pictures", ok: false, error: "ffmpeg exited 1" })).status).toBe(200);
    let row = await rowOf();
    expect(row.cut.stage).toBe("cut_review");
    expect(row.cut.pictureRender ?? null).toBeNull();
    expect(row.cut.slides!.every((s) => !s.burned)).toBe(true);
    expect(row.cut.lastPictureRender).toMatchObject({ error: expect.stringContaining("The text could not be put on your pictures") });

    await accept();
    const second = lastJob();
    expect(second.jobId).not.toBe(first.jobId);
    await callback({ jobId: second.jobId, kind: "pictures", ok: true, pictures: [{ sizeBytes: 5, width: 1080, height: 1350 }], computeSeconds: 2 });
    row = await rowOf();
    expect(row.cut.stage).toBe("cut_review");
    expect(row.cut.lastPictureRender).toMatchObject({ error: "The text could not be put on your pictures: a picture did not arrive whole." });
  });

  it("a render service from before pictures existed: a plain sentence, and nothing left waiting", async () => {
    worker.fetch.mockResolvedValueOnce(new Response('"kind" must be "render", "proxy" or "transcribe".', { status: 400 }));
    await setText("slide-01.jpg", block("Hook"));
    const res = await accept();
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe(PICTURES_NEED_NEW_SERVICE);
    const row = await rowOf();
    expect(row.cut.stage).toBe("cut_review");
    expect(row.cut.pictureRender ?? null).toBeNull();
  });
});
