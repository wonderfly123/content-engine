/**
 * Edit clips on the live site for a cut uploaded with its library clip list (lib/reels/cloud-render.ts): the clips
 * route plays web copies and renders in the cloud, the signed callback swaps the video in, revert, clip notes, the
 * media and thumbnail redirects, and the web copy callback. Any member who reaches the brand, not platform admin.
 * In-memory database; R2 and the render container are mocked.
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
  process.env.VIDEO_JOBS_DIR = "/nonexistent/cloud-routes-jobs";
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
import { GET as clipsGet, POST as clipsPost } from "../clips/route";
import { GET as mediaRoute } from "../media/route";
import { GET as listRoute, PATCH as patchRoute } from "../route";
import { GET as thumbRoute } from "../thumb/route";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let ref: string;
let asset: string;
const as = (user: Access | null) => { state.current = user; };
const json = (url: string, method: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const get = (url: string) => new NextRequest(`http://localhost${url}`);
const rowOf = async (id = ref) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id)))[0];
const assetOf = async (id = asset) => (await db.select().from(schema.assets).where(eq(schema.assets.id, id)))[0];
const callback = (payload: unknown, secret = "render-secret") => {
  const raw = JSON.stringify(payload);
  return renderCallback(new NextRequest("http://localhost/api/media/render", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-nekter-signature": signWorkerBody(secret, raw) } }));
};
const edit = (id = asset) => [{ file: id, in: 1, dur: 2, speed: 1 }, { file: id, in: 5, dur: 3, speed: 1, sound: true }];
const lastJob = () => JSON.parse(worker.fetch.mock.calls.at(-1)![1]!.body as string) as Record<string, any>;
async function saveEdit(): Promise<string> {
  const res = await clipsPost(json("/api/reels/clips", "POST", { ref, clips: edit() }));
  expect(res.status).toBe(200);
  return lastJob().jobId as string;
}
const acceptWith = (fields: Record<string, string> = {}) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ref, voice: "0", hook: "", ...fields })) form.set(k, v);
  return acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }));
};
const viewOf = async () => ((await (await listRoute(get(`/api/reels?brand=${a.slug}`))).json()) as { cuts: Array<Record<string, any>> }).cuts.find((c) => c.ref === ref)!;
const ok = (jobId: string, over: Record<string, unknown> = {}) => ({ jobId, kind: "render", ok: true, seconds: 5, sizeBytes: 4321, width: 1080, height: 1920, computeSeconds: 42.5, ...over });

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  ({ cutId: ref, assetId: asset } = await seedCloudReelCut(db, a, "Alpha"));
  await seedCloudReelCut(db, b, "Beta");
  as(a.user);
  vi.clearAllMocks();
});

describe("the cut's view", () => {
  it("offers Edit clips and clip notes to a member (not platform admin), with the web copies ready", async () => {
    const { cuts } = (await (await listRoute(get(`/api/reels?brand=${a.slug}`))).json()) as { cuts: Array<Record<string, unknown>> };
    expect(cuts.find((c) => c.ref === ref)).toMatchObject({ local: false, clips: true, cloudClips: true, rendering: null, renderError: null, clipsReady: true, clipsPreparing: 0, edited: false });
  });
});

describe("the live preview of an edit in flight", () => {
  it("is in the view as asset ids and timings only, and gone once the render lands", async () => {
    expect((await viewOf())).toMatchObject({ rendering: null, pendingClips: null, pendingEdit: null, cloudSound: { bed: false, voice: false } });
    const jobId = await saveEdit();
    const view = await viewOf();
    expect(view.pendingClips).toEqual([{ file: asset, in: 1, dur: 2, speed: 1 }, { file: asset, in: 5, dur: 3, speed: 1, sound: true }]);
    expect(view.pendingEdit).toEqual({ text: null, captions: null, accept: false });
    // Nothing of storage in what the browser gets.
    const raw = JSON.stringify(view);
    expect(raw).not.toContain("sig=secret");
    expect(raw).not.toMatch(/"(key|r2Key|storageUrl)"/);
    expect(raw).not.toContain(`ws/${a.workspaceId}`);
    await callback(ok(jobId));
    expect(await viewOf()).toMatchObject({ rendering: null, pendingClips: null, pendingEdit: null });
  });

  it("is not in the view for a render older than 30 minutes", async () => {
    await saveEdit();
    const row = await rowOf();
    const old = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, clips: { ...row.cut.clips!, render: { ...row.cut.clips!.render!, requestedAt: old } } } }).where(eq(schema.reelCuts.id, ref));
    expect(await viewOf()).toMatchObject({ rendering: null, pendingClips: null, pendingEdit: null });
  });
});

describe("GET /api/reels/media (audio and voice for the live preview)", () => {
  const sound = (file: string, id = ref) => mediaRoute(get(`/api/reels/media?ref=${id}&file=${file}`));
  const putBed = async () => {
    const bed = `ws/${a.workspaceId}/reels/${ref}/v1-bed-x.m4a`;
    const row = await rowOf();
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, clips: { ...row.cut.clips!, bed: { key: bed, sizeBytes: 10, contentType: "audio/mp4" } } } }).where(eq(schema.reelCuts.id, ref));
    return bed;
  };

  it("redirects audio to a short link to the bed, else the uploaded video, built from the row's own keys", async () => {
    const uploaded = (await rowOf()).cut.preview;
    let res = await sound("audio");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`https://r2.test/get/${uploaded}?exp=600&sig=secret`);
    const bed = await putBed();
    res = await sound("audio");
    expect(res.headers.get("location")).toBe(`https://r2.test/get/${bed}?exp=600&sig=secret`);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("redirects voice to the voice-over of the video, or of the render in flight, and is 404 when there is none", async () => {
    expect((await sound("voice")).status).toBe(404);
    const voice = { key: `ws/${a.workspaceId}/reels/${ref}/v1-voice-x.webm`, sizeBytes: 10, contentType: "audio/webm" as const };
    const row = await rowOf();
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, clips: { ...row.cut.clips!, voice } } }).where(eq(schema.reelCuts.id, ref));
    expect((await sound("voice")).headers.get("location")).toBe(`https://r2.test/get/${voice.key}?exp=600&sig=secret`);
    expect(await viewOf()).toMatchObject({ cloudSound: { voice: true } });
    // A render in flight that carries no voice-over: the preview has none.
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, clips: { ...row.cut.clips!, voice, render: { jobId: crypto.randomUUID(), requestedAt: new Date().toISOString(), by: "u", list: row.cut.clips!.list, key: "k" } } } }).where(eq(schema.reelCuts.id, ref));
    expect((await sound("voice")).status).toBe(404);
    expect(await viewOf()).toMatchObject({ cloudSound: { voice: false } });
  });

  it("is 404 for another workspace's member and for a cut without cloud clips, and still 400 for an unknown file", async () => {
    as(b.user);
    expect((await sound("audio")).status).toBe(404);
    expect((await sound("voice")).status).toBe(404);
    as(a.user);
    const plain = await seedReelCut(db, a, "Alpha");
    expect((await sound("audio", plain)).status).toBe(404);
    expect((await sound("bed")).status).toBe(400);
    // Not a way to a library video: footage keeps its own rule.
    expect((await mediaRoute(get(`/api/reels/media?ref=${ref}&footage=1&file=audio`))).status).toBe(404);
  });
});

describe("Accept while an edit is rendering", () => {
  it("marks the render accepted when it already carries what the reviewer chose; it lands in Final review", async () => {
    const jobId = await saveEdit();
    const res = await acceptWith();
    expect(res.status).toBe(200);
    expect(worker.fetch).toHaveBeenCalledTimes(1);
    const row = await rowOf();
    expect(row.cut.clips!.render).toMatchObject({ jobId, accept: true });
    expect(row.cut.stage).toBe("cut_review");
    expect(await viewOf()).toMatchObject({ rendering: expect.any(String), pendingEdit: { accept: true } });
    // Accepted already: pressing it again is refused plainly.
    expect(((await (await acceptWith()).json()) as { error: string }).error).toMatch(/already in/);
    await callback(ok(jobId));
    const landed = await rowOf();
    expect(landed.cut.stage).toBe("final_review");
    expect(landed.cut.clips!.render).toBeNull();
  });

  it("never waits when accepting needs other opening text or other captions: the accept is queued on the render", async () => {
    let jobId = await saveEdit();
    const res = await acceptWith({ hook: "Something new" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { cut: Record<string, unknown> }).cut).toMatchObject({ finishing: true, rendering: expect.any(String) });
    let row = await rowOf();
    expect(row.cut.clips!.render!.accept).toBeUndefined();
    expect(row.cut.clips!.queuedAccept).toMatchObject({ afterJob: jobId, text: { value: "Something new" }, voice: null });
    expect(row.cut.hook).toBe("Something new");

    // Captions switched on after the edit was saved are a different render from the one in flight: queued too.
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, clips: { ...row.cut.clips!, queuedAccept: null, render: null } } }).where(eq(schema.reelCuts.id, ref));
    jobId = await saveEdit();
    row = await rowOf();
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, captions: { on: true, style: { y: 70, size: 6, color: "yellow", width: 88 }, lines: [{ assetId: asset, from: 1, to: 2, text: "hello" }] } } }).where(eq(schema.reelCuts.id, ref));
    expect((await acceptWith({ hook: "Something new" })).status).toBe(200);
    expect((await rowOf()).cut.clips!.queuedAccept).toMatchObject({ afterJob: jobId });
  });

  it("is still refused for a render older than 30 minutes by the usual route (the render counts as failed)", async () => {
    await saveEdit();
    const row = await rowOf();
    const old = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, clips: { ...row.cut.clips!, render: { ...row.cut.clips!.render!, requestedAt: old } } } }).where(eq(schema.reelCuts.id, ref));
    // Not live: accept goes the ordinary way (nothing to render), no render is marked accepted.
    expect((await acceptWith()).status).toBe(200);
    expect((await rowOf()).cut.clips!.render?.accept).toBeUndefined();
  });
});

describe("GET /api/reels/clips", () => {
  it("gives the shots by asset id with lengths and labels, and asks for missing web copies", async () => {
    await db.update(schema.assets).set({ webCopyStatus: "none", webCopyKey: null }).where(eq(schema.assets.id, asset));
    const res = await clipsGet(get(`/api/reels/clips?ref=${ref}`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      // The library stores whole seconds (20): a shot may reach one more second, so `max` is 21.
      clips: [{ file: asset, in: 0, dur: 3, speed: 1, max: 21, label: "Alpha library clip" }, { file: asset, in: 5, dur: 3, speed: 1, sound: true, max: 21, label: "Alpha library clip" }],
      footage: [{ id: asset, label: "Alpha library clip", seconds: 20, ready: false }],
      problem: null,
    });
    expect(lastJob()).toMatchObject({ kind: "proxy", jobId: (await assetOf()).webCopyJobId });
  });

  it("is 404 for another workspace", async () => {
    as(b.user);
    expect((await clipsGet(get(`/api/reels/clips?ref=${ref}`))).status).toBe(404);
  });
});

describe("POST /api/reels/clips (save)", () => {
  it("records the render, sends the job in the contract's shape, and stores no link", async () => {
    const before = await rowOf();
    const res = await clipsPost(json("/api/reels/clips", "POST", { ref, clips: edit() }));
    expect(res.status).toBe(200);
    const { cut } = (await res.json()) as { cut: Record<string, unknown> };
    expect(cut).toMatchObject({ rendering: expect.any(String), cloudClips: true });
    const row = await rowOf();
    const render = row.cut.clips!.render!;
    expect(render).toMatchObject({ by: a.user.userId, list: [{ assetId: asset, in: 1, dur: 2, speed: 1 }, { assetId: asset, in: 5, dur: 3, speed: 1, sound: true }] });
    expect(render.key).toMatch(new RegExp(`^ws/${a.workspaceId}/reels/${ref}/v2-[0-9a-f-]+\\.mp4$`));
    const original = `https://r2.test/get/ws/${a.workspaceId}/library/${asset}-clip.mov?exp=3600&sig=secret`;
    expect(lastJob()).toEqual({
      kind: "render",
      jobId: render.jobId,
      clips: [{ url: original, in: 1, dur: 2, speed: 1, cropX: null, sound: false }, { url: original, in: 5, dur: 3, speed: 1, cropX: null, sound: true }],
      audio: { url: `https://r2.test/get/${before.cut.preview}?exp=3600&sig=secret` },
      output: { url: `https://r2.test/put/${render.key}?exp=3600&sig=secret`, contentType: "video/mp4" },
      callbackUrl: "https://app.nekter.test/api/media/render",
    });
    expect(worker.fetch.mock.calls.at(-1)![0]).toBe("https://render.test");
    expect(JSON.stringify(row)).not.toContain("sig=secret");
    expect(row.version).toBe(1);
    expect(row.cut.preview).toBe(before.cut.preview);
  });

  it("does nothing for the same list, refuses while rendering, and refuses accept and clip notes meanwhile", async () => {
    const same = await clipsPost(json("/api/reels/clips", "POST", { ref, clips: [{ file: asset, in: 0, dur: 3, speed: 1 }, { file: asset, in: 5, dur: 3, speed: 1, sound: true }] }));
    expect(same.status).toBe(200);
    expect(worker.fetch).not.toHaveBeenCalled();
    expect((await rowOf()).cut.clips!.render).toBeUndefined();

    await saveEdit();
    const again = await clipsPost(json("/api/reels/clips", "POST", { ref, clips: [{ file: asset, in: 0, dur: 6, speed: 1 }] }));
    expect(again.status).toBe(400);
    expect(((await again.json()) as { error: string }).error).toMatch(/still rendering/);
    // Accept with a voice-over needs a render of its own and a recording: none was uploaded, so it is refused plainly.
    const res = await acceptWith({ voice: "1" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("Your recording did not arrive. Record it again.");
    expect((await patchRoute(json("/api/reels", "PATCH", { ref, action: "request_changes", clipNotes: [{ clip: 1, from: 0, to: 2, text: "x" }] }))).status).toBe(400);
    expect((await rowOf()).cut.stage).toBe("cut_review");
  });

  it("treats a render older than 30 minutes as failed: shown at once, cleared by the next save", async () => {
    await saveEdit();
    const row = await rowOf();
    const old = { ...row.cut, clips: { ...row.cut.clips!, render: { ...row.cut.clips!.render!, requestedAt: new Date(Date.now() - 31 * 60_000).toISOString() } } };
    await db.update(schema.reelCuts).set({ cut: old }).where(eq(schema.reelCuts.id, ref));
    const { cuts } = (await (await listRoute(get(`/api/reels?brand=${a.slug}`))).json()) as { cuts: Array<Record<string, unknown>> };
    expect(cuts.find((c) => c.ref === ref)).toMatchObject({ rendering: null, renderError: "Your edit took too long to render." });
    const res = await clipsPost(json("/api/reels/clips", "POST", { ref, clips: [{ file: asset, in: 0, dur: 6, speed: 1 }] }));
    expect(res.status).toBe(200);
    expect((await rowOf()).cut.clips!.render!.list).toEqual([{ assetId: asset, in: 0, dur: 6, speed: 1 }]);
  });

  it("refuses footage the cut does not use, another workspace's asset, and runs past the end, without a job", async () => {
    const other = (await db.select().from(schema.assets).where(eq(schema.assets.brandId, b.brandId))).find((x) => x.storageUrl.startsWith("r2://"))!.id;
    const own = crypto.randomUUID();
    await db.insert(schema.assets).values({ id: own, brandId: a.brandId, kind: "video", label: "Other", storageUrl: `r2://ws/${a.workspaceId}/library/${own}-b.mov`, durationSec: 20 });
    for (const clips of [edit(other), edit(own), [{ file: asset, in: 18.5, dur: 3, speed: 1 }]]) {
      const res = await clipsPost(json("/api/reels/clips", "POST", { ref, clips }));
      expect(res.status).toBe(400);
    }
    expect(worker.fetch).not.toHaveBeenCalled();
    expect((await rowOf()).cut.clips!.render).toBeUndefined();
  });

  it("clears the render and answers plainly when the container refuses or is not set up", async () => {
    worker.fetch.mockResolvedValueOnce(new Response("A clip's link is not https.", { status: 400 }));
    const res = await clipsPost(json("/api/reels/clips", "POST", { ref, clips: edit() }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("The render service refused the job: A clip's link is not https.");
    expect((await rowOf()).cut.clips!.render).toBe(null);

    const url = process.env.CF_RENDER_URL;
    delete process.env.CF_RENDER_URL;
    try {
      const off = await clipsPost(json("/api/reels/clips", "POST", { ref, clips: edit() }));
      expect(((await off.json()) as { error: string }).error).toMatch(/Cloud rendering is not set up/);
    } finally {
      process.env.CF_RENDER_URL = url;
    }
  });
});

describe("the audio under a render", () => {
  it("is the cut's sound bed when it has one", async () => {
    const bed = `ws/${a.workspaceId}/reels/${ref}/v1-bed-x.m4a`;
    const row = await rowOf();
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, clips: { ...row.cut.clips!, bed: { key: bed, sizeBytes: 10, contentType: "audio/mp4" } } } }).where(eq(schema.reelCuts.id, ref));
    await saveEdit();
    expect(lastJob().audio).toEqual({ url: `https://r2.test/get/${bed}?exp=3600&sig=secret` });
    // The bed stays with the cut once the render lands.
    await callback(ok(lastJob().jobId as string));
    expect((await rowOf()).cut.clips!.bed?.key).toBe(bed);
  });

  it("is otherwise the uploaded video's audio, never a later render's", async () => {
    const uploaded = (await rowOf()).cut.preview;
    await callback(ok(await saveEdit()));
    expect((await rowOf()).cut.preview).not.toBe(uploaded);
    const res = await clipsPost(json("/api/reels/clips", "POST", { ref, clips: [{ file: asset, in: 0, dur: 5, speed: 1 }] }));
    expect(res.status).toBe(200);
    expect(lastJob().audio).toEqual({ url: `https://r2.test/get/${uploaded}?exp=3600&sig=secret` });
  });
});

describe("POST /api/media/render (render)", () => {
  it("refuses a bad or missing signature before anything happens", async () => {
    const jobId = await saveEdit();
    const before = await rowOf();
    expect((await callback(ok(jobId), "wrong-secret")).status).toBe(403);
    expect((await renderCallback(new NextRequest("http://localhost/api/media/render", { method: "POST", body: JSON.stringify(ok(jobId)) }))).status).toBe(403);
    expect(await rowOf()).toEqual(before);
  });

  it("swaps the video in: history, version, media row, notes kept, list and original recorded; a replay changes nothing", async () => {
    await patchRoute(json("/api/reels", "PATCH", { ref, action: "request_changes", note: "Shorter" }));
    await db.update(schema.reelCuts).set({ cut: { ...(await rowOf()).cut, edits: { keep: [{ from: 0, to: 4 }], seconds: 4 } } }).where(eq(schema.reelCuts.id, ref));
    const before = await rowOf();
    const jobId = await saveEdit();
    const key = (await rowOf()).cut.clips!.render!.key;
    const res = await callback(ok(jobId));
    expect(res.status).toBe(200);
    expect(r2.headObject).toHaveBeenCalledWith(key);
    const row = await rowOf();
    expect(row.version).toBe(2);
    expect(row.history).toEqual([expect.objectContaining({ version: 1, key: before.cut.preview, mediaId: before.cut.mediaId })]);
    expect(row.cut).toMatchObject({ preview: key, final: key, seconds: 5, note: "Shorter", changesRequested: true, stage: "cut_review" });
    expect(row.cut.edits).toBeUndefined();
    expect(row.cut.clips).toMatchObject({ list: [{ assetId: asset, in: 1, dur: 2, speed: 1 }, { assetId: asset, in: 5, dur: 3, speed: 1, sound: true }], render: null, original: { key: before.cut.preview, seconds: 6 }, lastRender: { ok: true, computeSeconds: 42.5 } });
    const [media] = await db.select().from(schema.mediaObjects).where(eq(schema.mediaObjects.id, row.cut.mediaId!));
    expect(media).toMatchObject({ r2Key: key, sizeBytes: 4321, kind: "preview", brandId: a.brandId, workspaceId: a.workspaceId });
    const { cuts } = (await (await listRoute(get(`/api/reels?brand=${a.slug}`))).json()) as { cuts: Array<Record<string, unknown>> };
    expect(cuts.find((c) => c.ref === ref)).toMatchObject({ edited: true, rendering: null, version: 2 });

    const replay = await callback(ok(jobId));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ applied: false });
    expect(await rowOf()).toEqual(row);
  });

  it("keeps the old video on a failure, and on a file that did not arrive whole", async () => {
    let jobId = await saveEdit();
    const before = await rowOf();
    await callback({ jobId, kind: "render", ok: false, error: "A source could not be read." });
    let row = await rowOf();
    expect(row.cut.preview).toBe(before.cut.preview);
    expect(row.version).toBe(1);
    expect(row.cut.clips).toMatchObject({ render: null, lastRender: { ok: false, error: "Your edit could not be rendered (A source could not be read)." } });
    const { cuts } = (await (await listRoute(get(`/api/reels?brand=${a.slug}`))).json()) as { cuts: Array<Record<string, unknown>> };
    expect(cuts.find((c) => c.ref === ref)).toMatchObject({ rendering: null, renderError: "Your edit could not be rendered (A source could not be read)." });

    jobId = await saveEdit();
    r2.headObject.mockResolvedValueOnce({ size: 10, contentType: "video/mp4", etag: '"e"' });
    await callback(ok(jobId));
    row = await rowOf();
    expect(row.cut.preview).toBe(before.cut.preview);
    expect(row.cut.clips!.lastRender).toMatchObject({ ok: false, error: "Your edit could not be rendered: the new video did not arrive whole." });
  });

  it("acknowledges and ignores an unknown or superseded job", async () => {
    const first = await saveEdit();
    await db.update(schema.reelCuts).set({ cut: { ...(await rowOf()).cut, clips: { ...(await rowOf()).cut.clips!, render: null } } }).where(eq(schema.reelCuts.id, ref));
    const second = await saveEdit();
    const before = await rowOf();
    for (const jobId of [first, crypto.randomUUID()]) {
      const res = await callback(ok(jobId));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ applied: false });
    }
    expect(await rowOf()).toEqual(before);
    expect(before.cut.clips!.render!.jobId).toBe(second);
  });
});

describe("POST /api/reels/clips (revert)", () => {
  it("brings back the uploader's list and video with no render, when that file is still stored", async () => {
    const before = await rowOf();
    expect((await clipsPost(json("/api/reels/clips", "POST", { ref, revert: true }))).status).toBe(400);
    await callback(ok(await saveEdit()));
    worker.fetch.mockClear();
    r2.headObject.mockResolvedValueOnce(null);
    const gone = await clipsPost(json("/api/reels/clips", "POST", { ref, revert: true }));
    expect(((await gone.json()) as { error: string }).error).toMatch(/no longer stored/);
    const res = await clipsPost(json("/api/reels/clips", "POST", { ref, revert: true }));
    expect(res.status).toBe(200);
    const row = await rowOf();
    expect(row.cut).toMatchObject({ preview: before.cut.preview, final: before.cut.preview, mediaId: before.cut.mediaId, seconds: 6 });
    expect(row.cut.clips).toMatchObject({ list: before.cut.clips!.list, render: null });
    expect(row.cut.clips!.original).toBeUndefined();
    expect(row.version).toBe(3);
    expect(worker.fetch).not.toHaveBeenCalled();
  });
});

describe("clip notes on a cloud cut", () => {
  it("pin against the cloud list with the asset id and its title", async () => {
    const res = await patchRoute(json("/api/reels", "PATCH", { ref, action: "request_changes", clipNotes: [{ clip: 2, from: 3.5, to: 4.5, text: "Too dark" }] }));
    expect(res.status).toBe(200);
    expect((await rowOf()).cut.clipNotes).toEqual([{ clip: 2, file: asset, label: "Alpha library clip", from: 5.5, to: 6.5, at: 3.5, until: 4.5, whole: false, text: "Too dark" }]);
    expect((await patchRoute(json("/api/reels", "PATCH", { ref, action: "request_changes", clipNotes: [{ clip: 3, from: 0, to: 1, text: "x" }] }))).status).toBe(400);
  });
});

describe("footage and thumbnails for the editor", () => {
  it("redirects to the web copy and the library thumbnail of an asset the cut uses, and 404s anything else", async () => {
    const res = await mediaRoute(get(`/api/reels/media?ref=${ref}&footage=1&file=${asset}`));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`https://r2.test/get/ws/${a.workspaceId}/webcopy/${asset}.mp4?exp=600&sig=secret`);
    const thumb = await thumbRoute(get(`/api/reels/thumb?ref=${ref}&file=${asset}&t=1.0`));
    expect(thumb.status).toBe(302);
    expect(thumb.headers.get("location")).toBe("https://files.test/alpha/library-thumb.jpg");

    const other = (await db.select().from(schema.assets).where(eq(schema.assets.brandId, b.brandId))).find((x) => x.storageUrl.startsWith("r2://"))!.id;
    const own = crypto.randomUUID();
    await db.insert(schema.assets).values({ id: own, brandId: a.brandId, kind: "video", label: "Other", storageUrl: `r2://ws/${a.workspaceId}/library/${own}-b.mov`, thumbnailUrl: "https://files.test/x.jpg", webCopyStatus: "ready", webCopyKey: `ws/${a.workspaceId}/webcopy/${own}.mp4` });
    for (const id of [other, own, "previews/a.mp4"]) {
      expect((await mediaRoute(get(`/api/reels/media?ref=${ref}&footage=1&file=${id}`))).status).toBe(404);
      expect((await thumbRoute(get(`/api/reels/thumb?ref=${ref}&file=${id}`))).status).toBe(404);
    }
    // Not ready yet: 404 until it is.
    await db.update(schema.assets).set({ webCopyStatus: "pending" }).where(eq(schema.assets.id, asset));
    expect((await mediaRoute(get(`/api/reels/media?ref=${ref}&footage=1&file=${asset}`))).status).toBe(404);
  });
});

describe("POST /api/media/render (proxy)", () => {
  it("marks the web copy ready once, after checking it arrived; a failure or a stale job is recorded or ignored", async () => {
    await db.update(schema.assets).set({ webCopyStatus: "none", webCopyKey: null }).where(eq(schema.assets.id, asset));
    await clipsGet(get(`/api/reels/clips?ref=${ref}`));
    const jobId = (await assetOf()).webCopyJobId!;
    // Asking again while pending sends nothing.
    worker.fetch.mockClear();
    await clipsGet(get(`/api/reels/clips?ref=${ref}`));
    expect(worker.fetch).not.toHaveBeenCalled();

    expect((await callback({ ...ok(crypto.randomUUID()), kind: "proxy" })).status).toBe(200);
    expect((await assetOf()).webCopyStatus).toBe("pending");
    const res = await callback({ ...ok(jobId), kind: "proxy", computeSeconds: 7 });
    expect(await res.json()).toMatchObject({ applied: true, ready: true });
    expect(await assetOf()).toMatchObject({ webCopyStatus: "ready", webCopyKey: `ws/${a.workspaceId}/webcopy/${asset}.mp4`, webCopySizeBytes: 4321, webCopyComputeSeconds: 7 });
    expect(await (await callback({ jobId, kind: "proxy", ok: false, error: "x" })).json()).toMatchObject({ applied: false });
    expect((await assetOf()).webCopyStatus).toBe("ready");
  });

  it("records a failed copy, and asks again only after 30 minutes", async () => {
    await db.update(schema.assets).set({ webCopyStatus: "none", webCopyKey: null }).where(eq(schema.assets.id, asset));
    await clipsGet(get(`/api/reels/clips?ref=${ref}`));
    await callback({ jobId: (await assetOf()).webCopyJobId!, kind: "proxy", ok: false, error: "Unreadable." });
    expect(await assetOf()).toMatchObject({ webCopyStatus: "failed", webCopyError: "Unreadable." });
    worker.fetch.mockClear();
    await clipsGet(get(`/api/reels/clips?ref=${ref}`));
    expect(worker.fetch).not.toHaveBeenCalled();
    await db.update(schema.assets).set({ webCopyRequestedAt: new Date(Date.now() - 31 * 60_000) }).where(eq(schema.assets.id, asset));
    await clipsGet(get(`/api/reels/clips?ref=${ref}`));
    expect(worker.fetch).toHaveBeenCalledTimes(1);
    expect((await assetOf()).webCopyStatus).toBe("pending");
  });
});
