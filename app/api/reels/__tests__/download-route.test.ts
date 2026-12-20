/**
 * Download on Review and edit (lib/reels/cloud-download.ts): which cuts download their own file at once, the side render
 * made with the reviewer's current choices (the same job body Accept sends), reuse of a ready file, a fresh render for
 * changed choices, the render callback landing only the download, and access control. In-memory database; R2 and the
 * render container are mocked.
 */
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedCloudReelCut, seedReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.APP_URL = "https://app.nekter.test";
  process.env.CF_RENDER_URL = "https://render.test";
  process.env.CF_RENDER_SECRET = "render-secret";
  process.env.VIDEO_JOBS_DIR = "/nonexistent/download-jobs";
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
  presignGet: vi.fn((key: string, expires?: number, opts?: { downloadAs?: string }) => `https://r2.test/get/${key}?exp=${expires}${opts?.downloadAs ? `&as=${encodeURIComponent(opts.downloadAs)}` : ""}`),
  headObject: vi.fn(async (_key: string): Promise<{ size: number; contentType: string; etag: string } | null> => ({ size: 4321, contentType: "video/mp4", etag: '"e"' })),
  deleteObject: vi.fn(async (_key: string) => undefined),
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));
const worker = vi.hoisted(() => ({ fetch: vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 202 })) }));
vi.stubGlobal("fetch", worker.fetch);

import { signWorkerBody } from "@/lib/media/worker-signature";
import { POST as renderCallback } from "@/app/api/media/render/route";
import { GET as downloadGet, POST as downloadPost } from "../download/route";
import { POST as acceptRoute } from "../accept/route";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let ref: string;
let bRef: string;
const as = (user: Access | null) => { state.current = user; };
const rowOf = async (id = ref) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id)))[0];
const setCut = async (over: Record<string, unknown>, id = ref) => db.update(schema.reelCuts).set({ cut: { ...(await rowOf(id)).cut, ...over } }).where(eq(schema.reelCuts.id, id));
const choices = (over: Record<string, unknown> = {}) => ({ ref, voice: false, hook: "Watch this", placement: { seconds: 4, x: 40, y: 30 }, style: null, start: true, ...over });
const press = (over: Record<string, unknown> = {}) => downloadPost(new NextRequest("http://localhost/api/reels/download", { method: "POST", body: JSON.stringify(choices(over)), headers: { "content-type": "application/json" } }));
const answerOf = async (res: Response) => (await res.json()) as Record<string, any>;
const fetchGet = (q: Record<string, string>) => downloadGet(new NextRequest(`http://localhost/api/reels/download?${new URLSearchParams(q).toString()}`));
const jobs = () => worker.fetch.mock.calls.filter(([url]) => String(url).startsWith("https://render.test")).map(([, init]) => JSON.parse(init!.body as string) as Record<string, any>);
const callback = (payload: unknown) => {
  const raw = JSON.stringify(payload);
  return renderCallback(new NextRequest("http://localhost/api/media/render", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-nekter-signature": signWorkerBody("render-secret", raw) } }));
};
const ok = (jobId: string, over: Record<string, unknown> = {}) => ({ jobId, kind: "render", ok: true, seconds: 6, sizeBytes: 4321, width: 1080, height: 1920, computeSeconds: 40, ...over });
/** The row without its download: what a download must never change. */
const withoutDownload = (row: Awaited<ReturnType<typeof rowOf>>) => {
  const { download: _d, ...clips } = row.cut.clips ?? { list: [] };
  return { cut: { ...row.cut, clips }, version: row.version, history: row.history, updatedAt: row.updatedAt, status: row.status };
};

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  ({ cutId: ref } = await seedCloudReelCut(db, a, "Alpha"));
  ({ cutId: bRef } = await seedCloudReelCut(db, b, "Beta"));
  as(a.user);
  vi.clearAllMocks();
});

describe("which cuts download their own file at once", () => {
  it("a cloud cut whose video already is what the player shows (no text, no captions, no voice-over)", async () => {
    expect(await answerOf(await press({ hook: "" }))).toEqual({ state: "file" });
    expect(jobs()).toHaveLength(0);
  });

  it("a cloud cut whose text is burned in exactly as chosen", async () => {
    await setCut({ hook: "Old", hookBurned: "Old", clips: { ...(await rowOf()).cut.clips!, burned: { value: "Old", seconds: 3, x: 50, y: 20 } } });
    expect(await answerOf(await press({ hook: "Old", placement: { seconds: 3, x: 50, y: 20 } }))).toEqual({ state: "file" });
    expect(jobs()).toHaveLength(0);
  });

  it("a cut uploaded without a clip list, and a cut past Review and edit", async () => {
    const plain = await seedReelCut(db, a, "Alpha");
    expect(await answerOf(await press({ ref: plain }))).toEqual({ state: "file" });
    await setCut({ stage: "final_review" });
    expect(await answerOf(await press())).toEqual({ state: "file" });
    await setCut({ stage: "scheduled" });
    expect(await answerOf(await press())).toEqual({ state: "file" });
    expect(jobs()).toHaveLength(0);
  });
});

describe("a download made with the reviewer's choices", () => {
  it("renders the same job Accept would, and changes nothing on the cut but its download", async () => {
    const before = await rowOf();
    expect(await answerOf(await press())).toEqual({ state: "rendering" });
    const [job] = jobs();
    expect(job).toMatchObject({ kind: "render", text: { value: "Watch this", seconds: 4, x: 40, y: 30 } });
    expect(job.output.url).toContain(`ws/${a.workspaceId}/reels/${ref}/download-`);
    expect(job.voice).toBeUndefined();
    const after = await rowOf();
    expect(withoutDownload(after)).toEqual(withoutDownload(before));
    expect(after.cut.clips?.download).toMatchObject({ status: "rendering", jobId: job.jobId });

    // The same body as Accept for the same choices (apart from the job id and the output link).
    await setCut({ clips: { ...(await rowOf()).cut.clips!, download: null } });
    const form = new FormData();
    for (const [k, v] of Object.entries({ ref, voice: "0", hook: "Watch this", hookSeconds: "4", hookX: "40", hookY: "30" })) form.set(k, v);
    expect((await acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }))).status).toBe(200);
    const acceptJob = jobs().at(-1)!;
    const same = (j: Record<string, any>) => ({ ...j, jobId: "", output: { ...j.output, url: "" } });
    expect(same(acceptJob)).toEqual(same(job));
  });

  it("waits for its render, lands only the download, then reuses the file until a choice changes", async () => {
    await answerOf(await press());
    expect(await answerOf(await press())).toEqual({ state: "rendering" });
    expect(await answerOf(await press({ start: false }))).toEqual({ state: "rendering" });
    expect(jobs()).toHaveLength(1);
    const [job] = jobs();
    const before = await rowOf();

    expect(await (await callback(ok(job.jobId, { text: true }))).json()).toMatchObject({ applied: true, rendered: true });
    const landed = await rowOf();
    expect(withoutDownload(landed)).toEqual(withoutDownload(before));
    expect(landed.cut.stage).toBe("cut_review");
    expect(landed.cut.clips?.download).toMatchObject({ status: "ready", sizeBytes: 4321 });

    const ready = await answerOf(await press());
    expect(ready).toEqual({ state: "ready", fingerprint: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(jobs()).toHaveLength(1);
    const res = await fetchGet({ ref, fp: ready.fingerprint });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain(landed.cut.clips!.download!.key);
    expect(res.headers.get("location")).toContain(encodeURIComponent("Alpha cloud cut v1.mp4"));

    // Another choice: a fresh render, and the earlier file goes.
    expect(await answerOf(await press({ hook: "Other words" }))).toEqual({ state: "rendering" });
    expect(jobs()).toHaveLength(2);
    expect(r2.deleteObject).toHaveBeenCalledWith(landed.cut.clips!.download!.key);
    expect((await fetchGet({ ref, fp: ready.fingerprint })).status).toBe(404);
  });

  it("a failed render is said in plain words and can be pressed again", async () => {
    await press();
    const [job] = jobs();
    await callback({ jobId: job.jobId, kind: "render", ok: false, error: "ffmpeg exited" });
    const failed = await answerOf(await press({ start: false }));
    expect(failed).toEqual({ state: "failed", error: "The download could not be made (ffmpeg exited)." });
    expect(await answerOf(await press())).toEqual({ state: "rendering" });
    expect(jobs()).toHaveLength(2);
  });

  it("a render that did not confirm the text counts as failed", async () => {
    await press();
    await callback(ok(jobs()[0].jobId));
    expect((await rowOf()).cut.clips?.download).toMatchObject({ status: "failed" });
  });

  it("refuses while a clip edit renders", async () => {
    await setCut({ clips: { ...(await rowOf()).cut.clips!, render: { jobId: crypto.randomUUID(), requestedAt: new Date().toISOString(), by: "u", list: [], key: "k" } } });
    const res = await press();
    expect(res.status).toBe(400);
    expect(jobs()).toHaveLength(0);
  });
});

describe("access", () => {
  it("another workspace's cut reads as missing, and no answer holds a storage key", async () => {
    expect((await press({ ref: bRef })).status).toBe(404);
    as(b.user);
    const text = await (await press({ ref: bRef })).text();
    expect(text).not.toContain("ws/");
    expect((await fetchGet({ ref, fp: "0".repeat(32) })).status).toBe(404);
  });

  it("checks what the browser sends", async () => {
    expect((await press({ style: { size: 7, color: "#ff0000" } })).status).toBe(400);
    expect((await press({ hook: "x".repeat(121) })).status).toBe(400);
    expect((await press({ voice: "1" })).status).toBe(400);
    expect((await fetchGet({ ref, fp: "../../etc" })).status).toBe(400);
    as(null);
    expect((await press()).status).toBe(401);
  });
});
