/**
 * Opening text size and colour, and captions tied to shots, on the live Review and edit screen: what the view carries,
 * saving the reviewer's caption edits (PATCH save_captions), and the render job the server builds from stored settings
 * at Accept and at a clip save, the stale-video rule for each setting, the callback that lands it (or catches an older
 * render service), and separation between workspaces and brands for every changed route. In-memory database; R2 and
 * the render container are mocked.
 */
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedCloudReelCut, seedRestrictedStaff, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.APP_URL = "https://app.nekter.test";
  process.env.CF_RENDER_URL = "https://render.test";
  process.env.CF_RENDER_SECRET = "render-secret";
  process.env.VIDEO_JOBS_DIR = "/nonexistent/captions-jobs";
  return { current: null as unknown };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));
const r2 = vi.hoisted(() => ({
  presignPut: vi.fn((key: string, expires?: number) => `https://r2.test/put/${key}?exp=${expires}&sig=secret`),
  presignGet: vi.fn((key: string, expires?: number) => `https://r2.test/get/${key}?exp=${expires}&sig=secret`),
  headObject: vi.fn(async (_key: string): Promise<{ size: number; contentType: string; etag: string } | null> => ({ size: 4321, contentType: "video/mp4", etag: '"e"' })),
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));
const worker = vi.hoisted(() => ({ fetch: vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 202 })) }));
vi.stubGlobal("fetch", worker.fetch);

import { signWorkerBody } from "@/lib/media/worker-signature";
import { POST as renderCallback } from "@/app/api/media/render/route";
import { POST as acceptRoute } from "../accept/route";
import { POST as clipsPost } from "../clips/route";
import { GET as listRoute, PATCH as patchRoute } from "../route";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let ref: string;
let asset: string;
let bRef: string;
const as = (user: Access | null) => { state.current = user; };
const json = (url: string, method: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const get = (url: string) => new NextRequest(`http://localhost${url}`);
const rowOf = async (id = ref) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id)))[0];
const setCut = async (over: Record<string, unknown>, id = ref) => db.update(schema.reelCuts).set({ cut: { ...(await rowOf(id)).cut, ...over } }).where(eq(schema.reelCuts.id, id));
const accept = (fields: Record<string, string> = {}, id = ref) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ref: id, voice: "0", hook: "", ...fields })) form.set(k, v);
  return acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }));
};
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;
const callback = (payload: unknown) => {
  const raw = JSON.stringify(payload);
  return renderCallback(new NextRequest("http://localhost/api/media/render", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-nekter-signature": signWorkerBody("render-secret", raw) } }));
};
const lastJob = () => JSON.parse(worker.fetch.mock.calls.at(-1)![1]!.body as string) as Record<string, any>;
const ok = (jobId: string, over: Record<string, unknown> = {}) => ({ jobId, kind: "render", ok: true, seconds: 6, sizeBytes: 4321, width: 1080, height: 1920, computeSeconds: 40, ...over });
const viewOf = async (id = ref) => ((await (await listRoute(get(`/api/reels?brand=${a.slug}`))).json()) as { cuts: Array<Record<string, any>> }).cuts.find((c) => c.ref === id)!;
const saveCaptions = (captions: unknown, id = ref) => patchRoute(json("/api/reels", "PATCH", { ref: id, action: "save_captions", captions }));
const edit = (over: Record<string, unknown> = {}) => ({ on: true, style: { y: 70, size: 6, color: "yellow" }, texts: ["one", "two", "unused"], ...over });

// The seeded cut: shot 1 is source 0-3 of the asset (cut 0-3), shot 2 is source 5-8 (cut 3-6).
const lines = () => [
  { assetId: asset, from: 1, to: 2, text: "one" }, // cut 1 to 2
  { assetId: asset, from: 5.5, to: 7, text: "two" }, // cut 3.5 to 5
  { assetId: asset, from: 10, to: 11, text: "unused" }, // no shot plays it
];
const withCaptions = (over: Record<string, unknown> = {}) => setCut({ captions: { lines: lines(), on: true, style: { y: 70, size: 6, color: "yellow" }, ...over } });
const jobCaptions = { lines: [{ from: 1, to: 2, text: "one" }, { from: 3.5, to: 5, text: "two" }], y: 70, sizePct: 6, color: "#E3A838" };
const resolved = { lines: [{ from: 1, to: 2, text: "one" }, { from: 3.5, to: 5, text: "two" }], y: 70, size: 6, color: "yellow" };

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  ({ cutId: ref, assetId: asset } = await seedCloudReelCut(db, a, "Alpha"));
  ({ cutId: bRef } = await seedCloudReelCut(db, b, "Beta"));
  as(a.user);
  vi.clearAllMocks();
});

describe("the view", () => {
  it("carries the lines, where each shows in the current video, and whether they are burned in; no key", async () => {
    await withCaptions();
    const cut = await viewOf();
    expect(cut.captions).toEqual({ on: true, style: { y: 70, size: 6, color: "yellow", width: 88 }, lines: lines(), windows: [{ line: 0, from: 1, to: 2 }, { line: 1, from: 3.5, to: 5 }], burned: false });
    await setCut({ clips: { ...(await rowOf()).cut.clips!, burnedCaptions: resolved } });
    expect((await viewOf()).captions.burned).toBe(true);
    expect(JSON.stringify(await viewOf())).not.toContain("ws/");
  });

  it("has no captions, size or colour for a cut uploaded before they existed", async () => {
    const cut = await viewOf();
    expect(cut.captions).toBe(null);
    expect(cut).not.toHaveProperty("hookSize");
    expect(cut).not.toHaveProperty("hookColor");
  });
});

describe("PATCH save_captions", () => {
  it("saves the words, on/off and the style; never the timing", async () => {
    await withCaptions();
    const res = await saveCaptions(edit({ on: false, style: { y: 82.34, size: 20, color: "white" }, texts: [" One! ", "two", ""] }));
    expect(res.status).toBe(200);
    expect((await rowOf()).cut.captions).toEqual({
      lines: [{ ...lines()[0], text: "One!" }, lines()[1], { ...lines()[2], text: "" }],
      on: false,
      style: { y: 82.3, size: 14, color: "white", width: 88 },
    });
  });

  it("saves the box width (clamped to 30..95), and keeps the stored one when a page sends none", async () => {
    await withCaptions();
    expect((await saveCaptions(edit({ style: { y: 70, size: 6, color: "yellow", width: 52.2 } }))).status).toBe(200);
    expect((await rowOf()).cut.captions!.style).toEqual({ y: 70, size: 6, color: "yellow", width: 52 });
    // An older page: no width in the style, the reviewer's stays.
    expect((await saveCaptions(edit({ style: { y: 60, size: 6, color: "yellow" } }))).status).toBe(200);
    expect((await rowOf()).cut.captions!.style).toEqual({ y: 60, size: 6, color: "yellow", width: 52 });
    expect((await saveCaptions(edit({ style: { y: 60, size: 6, color: "yellow", width: 3 } }))).status).toBe(200);
    expect((await rowOf()).cut.captions!.style.width).toBe(30);
    expect((await saveCaptions(edit({ style: { y: 60, size: 6, color: "yellow", width: 400 } }))).status).toBe(200);
    expect((await rowOf()).cut.captions!.style.width).toBe(95);
    expect((await viewOf()).captions.style.width).toBe(95);
  });

  it("refuses a width that is not a number, and never takes pixels", async () => {
    await withCaptions();
    const before = await rowOf();
    for (const width of ["60", null, true, { px: 400 }, [60]]) expect((await saveCaptions(edit({ style: { y: 70, size: 6, color: "yellow", width } }))).status, JSON.stringify(width)).toBe(400);
    expect((await saveCaptions(edit({ style: { y: 70, size: 6, color: "yellow", width: 60, widthPx: 600 } }))).status).toBe(400);
    expect(await rowOf()).toEqual(before);
  });

  it("refuses a hex colour, a timing, the wrong number of lines, a line break, a cut without captions, and a cut not in review", async () => {
    await withCaptions();
    const before = await rowOf();
    expect(await errorOf(await saveCaptions(edit({ style: { y: 70, size: 6, color: "#FFFFFF" } })))).toBe("Pick one of the colours shown.");
    expect(await errorOf(await saveCaptions(edit({ style: { y: 70, size: 6, color: "constructor" } })))).toBe("Pick one of the colours shown.");
    expect((await saveCaptions(edit({ style: { y: 70, size: 6, color: "white", px: 100 } }))).status).toBe(400);
    expect((await saveCaptions({ ...edit(), lines: [{ from: 0, to: 9 }] })).status).toBe(400);
    expect((await saveCaptions(edit({ texts: ["x".repeat(201), "", ""] }))).status).toBe(400);
    expect(await errorOf(await saveCaptions(edit({ texts: ["one"] })))).toBe("The captions changed. Reload and try again.");
    expect(await errorOf(await saveCaptions(edit({ texts: ["a\nb", "", ""] })))).toBe("A caption line cannot hold a line break.");
    expect((await saveCaptions(edit({ style: { y: Infinity, size: 6, color: "white" } }))).status).toBe(400);
    expect(await rowOf()).toEqual(before);
    await setCut({ stage: "final_review" });
    expect(await errorOf(await saveCaptions(edit()))).toMatch(/not waiting for review/);
    expect((await saveCaptions(edit(), bRef)).status).toBe(404); // another workspace's cut, named by a: not found
  });

  it("says plainly when the cut has no captions", async () => {
    expect(await errorOf(await saveCaptions(edit()))).toBe("This cut has no captions.");
  });

  it("is 404 for another workspace and for a member off the brand list, and writes nothing", async () => {
    await withCaptions();
    const before = await rowOf();
    as(b.user);
    expect((await saveCaptions(edit({ texts: ["taken", "", ""] }))).status).toBe(404);
    as((await seedRestrictedStaff(db, a, "00000000-0000-4000-8000-0000000000cc")).user);
    expect((await saveCaptions(edit({ texts: ["taken", "", ""] }))).status).toBe(404);
    expect(await rowOf()).toEqual(before);
  });
});

describe("Accept builds the job from stored settings", () => {
  it("burns the captions with windows the server worked out and the palette's hex", async () => {
    await withCaptions();
    expect((await accept()).status).toBe(200);
    const job = lastJob();
    expect(job.captions).toEqual(jobCaptions);
    expect(job.text).toBeUndefined();
    expect((await rowOf()).cut.clips!.render).toMatchObject({ accept: true, captions: resolved });
  });

  it("burns the opening text at the chosen size and colour: names in, hex out, stored on the cut", async () => {
    expect((await accept({ hook: "Watch this", hookSeconds: "4", hookX: "40", hookY: "30", hookSize: "11.5", hookColor: "white" })).status).toBe(200);
    expect(lastJob().text).toEqual({ value: "Watch this", seconds: 4, x: 40, y: 30, sizePct: 11.5, color: "#FFFFFF" });
    expect((await rowOf()).cut).toMatchObject({ hook: "Watch this", hookSize: 11.5, hookColor: "white" });
    // Today's look sends exactly the job it always did.
    await setCut({ clips: { list: (await rowOf()).cut.clips!.list } });
    expect((await accept({ hook: "Watch this", hookSeconds: "4", hookX: "40", hookY: "30", hookSize: "7", hookColor: "yellow" })).status).toBe(200);
    expect(lastJob().text).toEqual({ value: "Watch this", seconds: 4, x: 40, y: 30 });
  });

  it("takes the opening text's box width: clamped, stored, sent only when not 88; a page that sends none keeps the stored one", async () => {
    expect((await accept({ hook: "Hi", hookSize: "7", hookColor: "yellow", hookWidth: "40" })).status).toBe(200);
    expect(lastJob().text).toEqual({ value: "Hi", seconds: 3, x: 50, y: 20, widthPct: 40 });
    expect((await rowOf()).cut).toMatchObject({ hookWidth: 40 });
    await setCut({ clips: { list: (await rowOf()).cut.clips!.list } });
    expect((await accept({ hook: "Hi", hookSize: "8", hookColor: "yellow" })).status).toBe(200);
    expect(lastJob().text).toMatchObject({ sizePct: 8, widthPct: 40 });
    await setCut({ clips: { list: (await rowOf()).cut.clips!.list } });
    expect((await accept({ hook: "Hi", hookSize: "8", hookColor: "yellow", hookWidth: "5" })).status).toBe(200);
    expect(lastJob().text).toMatchObject({ widthPct: 30 });
    await setCut({ clips: { list: (await rowOf()).cut.clips!.list } });
    expect((await accept({ hook: "Hi", hookSize: "8", hookColor: "yellow", hookWidth: "88" })).status).toBe(200);
    expect(lastJob().text).not.toHaveProperty("widthPct");
  });

  it("keeps a line break the reviewer typed in the opening text, through the save and into the job", async () => {
    const words = "Hot apple cider,\nserved in real pumpkins";
    expect((await accept({ hook: words, hookSize: "7", hookColor: "yellow" })).status).toBe(200);
    expect(lastJob().text.value).toBe(words);
    expect((await rowOf()).cut.hook).toBe(words);
  });

  it("refuses a width that is not a number before anything is saved or sent", async () => {
    const before = await rowOf();
    for (const hookWidth of ["abc", "Infinity", "NaN", "40px", "1e999"]) expect((await accept({ hook: "Hi", hookSize: "8", hookColor: "yellow", hookWidth })).status, hookWidth).toBe(400);
    expect(await rowOf()).toEqual(before);
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it("refuses a hex or unknown colour from the browser, and clamps a size out of range", async () => {
    expect(await errorOf(await accept({ hook: "Hi", hookSize: "9", hookColor: "#FFFFFF" }))).toBe("Pick one of the colours shown.");
    expect(await errorOf(await accept({ hook: "Hi", hookSize: "9", hookColor: "red" }))).toBe("Pick one of the colours shown.");
    expect(worker.fetch).not.toHaveBeenCalled();
    expect((await accept({ hook: "Hi", hookSize: "99", hookColor: "black" })).status).toBe(200);
    expect(lastJob().text).toMatchObject({ sizePct: 14, color: "#111111" });
  });

  it("re-renders for each setting that differs from the video, and not when nothing does", async () => {
    await withCaptions();
    const land = async () => {
      const job = lastJob();
      await callback(ok(job.jobId, {
        text: Boolean(job.text), captions: Boolean(job.captions), textSizePct: job.text?.sizePct ?? (job.text ? 7 : null), textColor: job.text ? job.text.color ?? "#E3A838" : null,
        textWidthPct: job.text ? job.text.widthPct ?? 88 : null, captionsWidthPct: job.captions ? job.captions.widthPct ?? 88 : null,
      }));
      await setCut({ stage: "cut_review" });
    };
    const hook = { hook: "Hi", hookSeconds: "3", hookX: "50", hookY: "20", hookSize: "7", hookColor: "yellow" };
    expect((await accept(hook)).status).toBe(200);
    await land();
    expect((await rowOf()).cut.clips).toMatchObject({ burnedCaptions: resolved, burned: { value: "Hi" } });
    expect((await viewOf()).captions.burned).toBe(true);

    // Unchanged: no render, straight on.
    worker.fetch.mockClear();
    expect((await accept(hook)).status).toBe(200);
    expect(worker.fetch).not.toHaveBeenCalled();
    expect((await rowOf()).cut.stage).toBe("final_review");

    const renders = async (change: () => Promise<unknown>, fields = hook) => {
      await setCut({ stage: "cut_review" });
      await change();
      worker.fetch.mockClear();
      expect((await accept(fields)).status).toBe(200);
      expect(worker.fetch).toHaveBeenCalledTimes(1);
      const job = lastJob();
      await land();
      return job;
    };
    // Size, colour, a caption word, the captions' style, captions off: each one render that applies everything.
    expect((await renders(async () => undefined, { ...hook, hookSize: "9" })).text).toMatchObject({ sizePct: 9 });
    expect((await renders(async () => undefined, { ...hook, hookSize: "9", hookColor: "black" })).text).toMatchObject({ sizePct: 9, color: "#111111" });
    const fixed = await renders(() => saveCaptions(edit({ texts: ["won", "two", "unused"] })), { ...hook, hookSize: "9", hookColor: "black" });
    expect(fixed.captions.lines[0].text).toBe("won");
    expect(fixed.text).toMatchObject({ value: "Hi", sizePct: 9, color: "#111111" });
    expect((await renders(() => saveCaptions(edit({ texts: ["won", "two", "unused"], style: { y: 40, size: 6, color: "yellow" } })), { ...hook, hookSize: "9", hookColor: "black" })).captions).toMatchObject({ y: 40 });
    // The boxes' widths: the opening text's and the captions'. Each one render, wrapped at the new width; the same width again is no render.
    const narrowHook = { ...hook, hookSize: "9", hookColor: "black", hookWidth: "45" };
    expect((await renders(async () => undefined, narrowHook)).text).toMatchObject({ sizePct: 9, widthPct: 45 });
    expect((await rowOf()).cut).toMatchObject({ hookWidth: 45 });
    expect((await rowOf()).cut.clips!.burned).toMatchObject({ width: 45 });
    await setCut({ stage: "cut_review" });
    worker.fetch.mockClear();
    expect((await accept(narrowHook)).status).toBe(200);
    expect(worker.fetch).not.toHaveBeenCalled();
    const narrowCaps = await renders(() => saveCaptions(edit({ texts: ["won", "two", "unused"], style: { y: 40, size: 6, color: "yellow", width: 50 } })), narrowHook);
    expect(narrowCaps.captions).toMatchObject({ y: 40, widthPct: 50 });
    expect(narrowCaps.text).toMatchObject({ widthPct: 45 });
    const off = await renders(() => saveCaptions(edit({ on: false, texts: ["won", "two", "unused"], style: { y: 40, size: 6, color: "yellow", width: 50 } })), narrowHook);
    expect(off.captions).toBeUndefined();
    expect((await rowOf()).cut.clips!.burnedCaptions).toBeUndefined();
  });

  it("is refused for another workspace, whose own job never carries this cut's words", async () => {
    await withCaptions();
    const before = await rowOf();
    as(b.user);
    expect((await accept({ hook: "taken", hookSize: "9", hookColor: "white", hookWidth: "40" })).status).toBe(404);
    expect(await rowOf()).toEqual(before);
    expect(worker.fetch).not.toHaveBeenCalled();
    expect((await accept({ hook: "Theirs" }, bRef)).status).toBe(200);
    expect(JSON.stringify(lastJob())).not.toMatch(/"one"|"two"/);
  });
});

describe("the callback", () => {
  it("lands confirmed captions and look; an older render service that does not confirm them fails the render, old video kept", async () => {
    await withCaptions();
    const before = await rowOf();
    await accept({ hook: "Hi", hookSize: "12", hookColor: "white" });
    let job = lastJob();
    // An older worker: it burned the text in the house look and dropped the captions.
    await callback(ok(job.jobId, { text: true }));
    let row = await rowOf();
    expect(row.version).toBe(1);
    expect(row.cut).toMatchObject({ preview: before.cut.preview, stage: "cut_review", hookSize: 12, hookColor: "white" });
    expect(row.cut.clips!.lastRender).toMatchObject({ ok: false, error: "The render service needs its new version before it can add captions or change the size, colour or width of the text." });
    expect((await viewOf()).renderError).toMatch(/needs its new version/);

    await accept({ hook: "Hi", hookSize: "12", hookColor: "white" });
    job = lastJob();
    await callback(ok(job.jobId, { text: true, captions: true, textSizePct: 12, textColor: "#FFFFFF" }));
    row = await rowOf();
    expect(row.version).toBe(2);
    expect(row.cut).toMatchObject({ stage: "final_review", hookBurned: "Hi", hookSize: 12, hookColor: "white" });
    expect(row.cut.clips).toMatchObject({ burned: { value: "Hi", size: 12, color: "white" }, burnedCaptions: resolved });
  });

  it("fails a narrower box that a worker from before the width did not confirm", async () => {
    await accept({ hook: "Hi", hookSize: "7", hookColor: "yellow", hookWidth: "40" });
    const job = lastJob();
    // It burned the text, in the house look, wrapped at 88 (it does not know the width and echoes none).
    await callback(ok(job.jobId, { text: true, textSizePct: 7, textColor: "#E3A838" }));
    const row = await rowOf();
    expect(row.version).toBe(1);
    expect(row.cut.clips!.lastRender).toMatchObject({ ok: false, error: expect.stringMatching(/width of the text/) });
    expect(row.cut).toMatchObject({ hookWidth: 40 });
  });
});

describe("a clip save", () => {
  it("renders the captions worked out again for the new list: lines follow their shots", async () => {
    await withCaptions();
    // The two shots swapped and the first trimmed: source 5-8 now plays at 0-3, source 0.5-3 at 3-5.5.
    const res = await clipsPost(json("/api/reels/clips", "POST", { ref, clips: [{ file: asset, in: 5, dur: 3, speed: 1, sound: true }, { file: asset, in: 0.5, dur: 2.5, speed: 1 }] }));
    expect(res.status).toBe(200);
    expect(lastJob().captions).toEqual({ lines: [{ from: 0.5, to: 2, text: "two" }, { from: 3.5, to: 4.5, text: "one" }], y: 70, sizePct: 6, color: "#E3A838" });
    // The browser named only clips: no caption time, colour or position came from it.
    expect(lastJob().text).toBeUndefined();
  });

  it("refuses caption fields in a clip save body, and is 404 for another workspace", async () => {
    await withCaptions();
    expect((await clipsPost(json("/api/reels/clips", "POST", { ref, clips: [{ file: asset, in: 0, dur: 6, speed: 1 }], captions: { lines: [{ from: 0, to: 9, text: "injected" }] } }))).status).toBe(200);
    expect(JSON.stringify(lastJob())).not.toContain("injected");
    as(b.user);
    expect((await clipsPost(json("/api/reels/clips", "POST", { ref, clips: [{ file: asset, in: 0, dur: 6, speed: 1 }] }))).status).toBe(404);
  });
});
