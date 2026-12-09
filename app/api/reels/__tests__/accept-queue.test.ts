/**
 * Accept during a clip edit render never waits (lib/reels/accept-queue.ts): when the reviewer's choices differ from what
 * the render carries, the accept is queued on it; when the edit lands the render callback starts the accept render
 * (lib/reels/cloud-accept-queue.ts), and that one moves the cut to Final review. The cut leaves Review and edit at once
 * (`finishing`). Failures put it back in Review and edit with the render error and the choices kept.
 * In-memory database; R2 and the render container are mocked.
 */
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedCloudReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.APP_URL = "https://app.nekter.test";
  process.env.CF_RENDER_URL = "https://render.test";
  process.env.CF_RENDER_SECRET = "render-secret";
  process.env.VIDEO_JOBS_DIR = "/nonexistent/accept-queue-jobs";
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
import { GET as listRoute } from "../route";
import { POST as voiceRoute } from "../voice/route";

let db: TestDb;
let a: Seeded;
let ref: string;
let asset: string;
const json = (url: string, method: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const rowOf = async () => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref)))[0];
const callback = (payload: unknown) => {
  const raw = JSON.stringify(payload);
  return renderCallback(new NextRequest("http://localhost/api/media/render", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-nekter-signature": signWorkerBody("render-secret", raw) } }));
};
const lastJob = () => JSON.parse(worker.fetch.mock.calls.at(-1)![1]!.body as string) as Record<string, any>;
const ok = (jobId: string, over: Record<string, unknown> = {}) => ({ jobId, kind: "render", ok: true, seconds: 3, sizeBytes: 4321, width: 1080, height: 1920, computeSeconds: 30, ...over });
const accept = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ref, voice: "0", hook: "", ...fields })) form.set(k, v);
  return acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }));
};
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;
const viewOf = async () => ((await (await listRoute(new NextRequest(`http://localhost/api/reels?brand=${a.slug}`))).json()) as { cuts: Array<Record<string, any>> }).cuts.find((c) => c.ref === ref)!;

/** Saves a 3-second clip edit; returns its render job id. */
async function saveEdit(): Promise<string> {
  const res = await clipsPost(json("/api/reels/clips", "POST", { ref, clips: [{ file: asset, in: 0, dur: 3, speed: 1 }] }));
  expect(res.status).toBe(200);
  return lastJob().jobId as string;
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  ({ cutId: ref, assetId: asset } = await seedCloudReelCut(db, a, "Alpha"));
  state.current = a.user as Access;
  vi.clearAllMocks();
});

describe("Accept with new opening text while a clip edit renders", () => {
  it("is queued, leaves Review and edit at once, starts the accept render when the edit lands, then reaches Final review", async () => {
    const clipJob = await saveEdit();
    const res = await accept({ hook: "Watch this", hookSeconds: "6", hookX: "40", hookY: "30" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { cut: Record<string, unknown> }).cut).toMatchObject({ finishing: true });
    expect(worker.fetch).toHaveBeenCalledTimes(1);
    let row = await rowOf();
    expect(row.cut).toMatchObject({ stage: "cut_review", hook: "Watch this", hookSeconds: 6, hookPos: { x: 40, y: 30 } });
    expect(row.cut.clips!.render).toMatchObject({ jobId: clipJob });
    expect(row.cut.clips!.render!.accept).toBeUndefined();
    expect(row.cut.clips!.queuedAccept).toMatchObject({ afterJob: clipJob, text: { value: "Watch this", seconds: 6, x: 40, y: 30 }, voice: null, slug: a.slug });
    expect(await viewOf()).toMatchObject({ finishing: true, stage: "cut_review" });

    // Pressing Accept again, or editing the clips, is refused: it is accepted already.
    expect(await errorOf(await accept({ hook: "Other" }))).toMatch(/already in/);

    // The edit lands: the accept render starts straight away, with the text timed to fit the new 3-second video.
    expect((await callback(ok(clipJob))).status).toBe(200);
    expect(worker.fetch).toHaveBeenCalledTimes(2);
    const acceptJob = lastJob();
    expect(acceptJob.jobId).not.toBe(clipJob);
    expect(acceptJob.text).toMatchObject({ value: "Watch this", seconds: 3 });
    row = await rowOf();
    expect(row.version).toBe(2);
    expect(row.cut.stage).toBe("cut_review");
    expect(row.cut.clips!.queuedAccept).toBeUndefined();
    expect(row.cut.clips!.render).toMatchObject({ jobId: acceptJob.jobId, accept: true, text: { value: "Watch this", seconds: 3 } });
    expect(await viewOf()).toMatchObject({ finishing: true });
    expect(await errorOf(await clipsPost(json("/api/reels/clips", "POST", { ref, clips: [{ file: asset, in: 0, dur: 2, speed: 1 }] })))).toMatch(/still rendering|already in/);

    // The accept render lands: Final review, text burned in.
    await callback(ok(acceptJob.jobId as string, { text: true }));
    row = await rowOf();
    expect(row.version).toBe(3);
    expect(row.cut).toMatchObject({ stage: "final_review", hook: "Watch this", hookBurned: "Watch this" });
    expect(row.cut.clips).toMatchObject({ render: null, burned: { value: "Watch this", seconds: 3 } });
    expect(await viewOf()).toMatchObject({ finishing: false, stage: "final_review" });
  });

  it("keeps a recording made during the render and plays it in the accept render", async () => {
    const clipJob = await saveEdit();
    // A take can be uploaded while the edit renders.
    expect((await voiceRoute(json("/api/reels/voice", "POST", { ref, contentType: "audio/webm", sizeBytes: 4321 }))).status).toBe(200);
    const voiceKey = (await rowOf()).cut.clips!.voiceUpload!.key;
    expect((await accept({ voice: "1", hook: "" })).status).toBe(200);
    expect((await rowOf()).cut.clips!.queuedAccept).toMatchObject({ voice: { key: voiceKey, sizeBytes: 4321 } });
    // Once accepted, no new take.
    expect((await voiceRoute(json("/api/reels/voice", "POST", { ref, contentType: "audio/webm", sizeBytes: 10 }))).status).toBe(400);

    await callback(ok(clipJob));
    expect(lastJob().voice).toEqual({ url: `https://r2.test/get/${voiceKey}?exp=3600&sig=secret` });
    const row = await rowOf();
    expect(row.cut.clips!.voiceUpload).toBeUndefined();
    expect(row.cut.clips!.render).toMatchObject({ accept: true, voice: { key: voiceKey } });
    await callback(ok(lastJob().jobId as string, { voice: true }));
    expect((await rowOf()).cut).toMatchObject({ stage: "final_review", mode: "voice" });
  });
});

describe("when something fails", () => {
  it("the clip render fails: the queue is dropped and the cut is back in Review and edit with the error and its choices", async () => {
    const clipJob = await saveEdit();
    expect((await accept({ hook: "Watch this" })).status).toBe(200);
    await callback({ jobId: clipJob, kind: "render", ok: false, error: "A source could not be read." });
    expect(worker.fetch).toHaveBeenCalledTimes(1);
    const row = await rowOf();
    expect(row.cut).toMatchObject({ stage: "cut_review", hook: "Watch this" });
    expect(row.cut.clips!.queuedAccept).toBeUndefined();
    expect(await viewOf()).toMatchObject({ finishing: false, stage: "cut_review", renderError: "Your edit could not be rendered (A source could not be read)." });
    // Accepting again works the ordinary way: an accept render of its own.
    expect((await accept({ hook: "Watch this" })).status).toBe(200);
    expect((await rowOf()).cut.clips!.render).toMatchObject({ accept: true, text: { value: "Watch this" } });
  });

  it("the accept render fails: back in Review and edit with its error, the choices kept", async () => {
    const clipJob = await saveEdit();
    await accept({ hook: "Watch this" });
    await callback(ok(clipJob));
    await callback({ jobId: lastJob().jobId, kind: "render", ok: false, error: "No fonts." });
    const row = await rowOf();
    expect(row.cut).toMatchObject({ stage: "cut_review", hook: "Watch this", hookBurned: "" });
    expect(await viewOf()).toMatchObject({ finishing: false, renderError: "The new video could not be rendered (No fonts)." });
  });

  it("the render service refuses the accept render: back in Review and edit with that sentence", async () => {
    const clipJob = await saveEdit();
    await accept({ hook: "Watch this" });
    worker.fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await callback(ok(clipJob))).status).toBe(200);
    const row = await rowOf();
    expect(row.version).toBe(2);
    expect(row.cut.clips!.render).toBeNull();
    expect(row.cut.clips!.queuedAccept).toBeUndefined();
    expect(row.cut).toMatchObject({ stage: "cut_review", hook: "Watch this" });
    expect(await viewOf()).toMatchObject({ finishing: false, renderError: expect.stringMatching(/did not take the job/) });
  });

  it("a clip that left the library: the accept render is not started and the cut says why", async () => {
    const clipJob = await saveEdit();
    await accept({ hook: "Watch this" });
    await db.update(schema.assets).set({ archived: true }).where(eq(schema.assets.id, asset));
    await callback(ok(clipJob));
    expect(worker.fetch).toHaveBeenCalledTimes(1);
    expect(await viewOf()).toMatchObject({ finishing: false, renderError: expect.stringMatching(/no longer in this brand's library/) });
  });
});
