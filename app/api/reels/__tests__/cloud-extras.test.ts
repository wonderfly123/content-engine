/**
 * Voice-over and opening text on the live site for a cut uploaded with its library clip list (lib/reels/cloud-accept.ts):
 * the recording's upload link (POST /api/reels/voice), Accept starting a cloud render with the text and the recording,
 * the signed callback landing it (or not), and what the views show. Any member who reaches the brand, not platform
 * admin. In-memory database; R2 and the render container are mocked.
 */
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedCloudReelCut, seedReelCut, seedRestrictedStaff, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.APP_URL = "https://app.nekter.test";
  process.env.CF_RENDER_URL = "https://render.test";
  process.env.CF_RENDER_SECRET = "render-secret";
  process.env.VIDEO_JOBS_DIR = "/nonexistent/cloud-extras-jobs";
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
import { POST as voiceRoute } from "../voice/route";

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
const startVoice = (over: Record<string, unknown> = {}) => voiceRoute(json("/api/reels/voice", "POST", { ref, contentType: "audio/webm;codecs=opus", sizeBytes: 4321, ...over }));
const accept = (fields: Record<string, string>, audio?: Blob, id = ref) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ref: id, voice: "0", hook: "", ...fields })) form.set(k, v);
  if (audio) form.set("audio", audio, "voiceover");
  return acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }));
};
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;
const callback = (payload: unknown) => {
  const raw = JSON.stringify(payload);
  return renderCallback(new NextRequest("http://localhost/api/media/render", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-nekter-signature": signWorkerBody("render-secret", raw) } }));
};
const lastJob = () => JSON.parse(worker.fetch.mock.calls.at(-1)![1]!.body as string) as Record<string, any>;
const ok = (jobId: string, over: Record<string, unknown> = {}) => ({ jobId, kind: "render", ok: true, seconds: 6, sizeBytes: 4321, width: 1080, height: 1920, computeSeconds: 40, ...over });
const listView = async (slug = a.slug) => (await listRoute(get(`/api/reels?brand=${slug}`))).text();

/** A recording uploaded for the cut, then Accept with it and the given opening text. Returns the job sent. */
async function acceptWithVoice(hook = "Watch this", extra: Record<string, string> = {}): Promise<Record<string, any>> {
  expect((await startVoice()).status).toBe(200);
  const res = await accept({ voice: "1", hook, hookSeconds: "4", hookX: "40", hookY: "30", ...extra });
  expect(res.status).toBe(200);
  return lastJob();
}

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

describe("the cut's view", () => {
  it("offers voice-over and opening text for a cut with cloud clips, and never shows a key or the recording", async () => {
    await startVoice();
    const text = await listView();
    const cut = (JSON.parse(text) as { cuts: Array<Record<string, unknown>> }).cuts.find((c) => c.ref === ref);
    expect(cut).toMatchObject({ local: false, cloudExtras: true, extrasNote: null, textBurned: false, recorded: false });
    expect(text).not.toContain("ws/");
    expect(text).not.toContain("voiceUpload");
    const patched = await (await patchRoute(json("/api/reels", "PATCH", { ref, action: "save_caption", caption: "Hi" }))).text();
    expect(patched).not.toContain("ws/");
    expect(patched).not.toContain("voiceUpload");
  });

  it("says why not without a clip list, or without cloud rendering", async () => {
    const plain = await seedReelCut(db, a, "Alpha");
    let cuts = (JSON.parse(await listView()) as { cuts: Array<Record<string, unknown>> }).cuts;
    expect(cuts.find((c) => c.ref === plain)).toMatchObject({ cloudExtras: false, extrasNote: expect.stringMatching(/uploaded without its clip list/) });
    const url = process.env.CF_RENDER_URL;
    delete process.env.CF_RENDER_URL;
    try {
      cuts = (JSON.parse(await listView()) as { cuts: Array<Record<string, unknown>> }).cuts;
      expect(cuts.find((c) => c.ref === ref)).toMatchObject({ cloudExtras: false, extrasNote: expect.stringMatching(/^Cloud rendering is not set up/) });
    } finally {
      process.env.CF_RENDER_URL = url;
    }
  });
});

describe("POST /api/reels/voice", () => {
  it("records the upload on the row under the row's own workspace and id, and answers with a link", async () => {
    const res = await startVoice();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { uploadUrl: string; uploadHeaders: Record<string, string> };
    const upload = (await rowOf()).cut.clips!.voiceUpload!;
    expect(upload).toMatchObject({ sizeBytes: 4321, contentType: "audio/webm", by: a.user.userId });
    expect(upload.key).toMatch(new RegExp(`^ws/${a.workspaceId}/reels/${ref}/v1-voice-[0-9a-f-]+\\.webm$`));
    expect(body).toEqual({ uploadUrl: `https://r2.test/put/${upload.key}?exp=3600&sig=secret`, uploadHeaders: { "Content-Type": "audio/webm" } });
    // A newer take replaces the older one.
    await startVoice({ contentType: "audio/mp4" });
    expect((await rowOf()).cut.clips!.voiceUpload!.key).toMatch(/\.m4a$/);
  });

  it("refuses a bad type, an empty or too large take, a cut without cloud clips, the wrong stage, an accepted render in flight and a picture piece", async () => {
    for (const over of [{ contentType: "audio/mpeg" }, { sizeBytes: 0 }, { sizeBytes: 51 * 1024 * 1024 }]) expect((await startVoice(over)).status).toBe(400);
    const plain = await seedReelCut(db, a, "Alpha");
    expect(await errorOf(await startVoice({ ref: plain }))).toMatch(/uploaded without its clip list/);
    await setCut({ stage: "final_review" });
    expect(await errorOf(await startVoice())).toMatch(/not waiting for review/);
    // A clip edit rendering is no reason to refuse (the accept waits on it); one already accepted is.
    await setCut({ stage: "cut_review", clips: { ...(await rowOf()).cut.clips!, render: { jobId: crypto.randomUUID(), requestedAt: new Date().toISOString(), by: "u", list: [], key: "k", accept: true } } });
    expect(await errorOf(await startVoice())).toMatch(/already in/);
    await setCut({ clips: { list: (await rowOf()).cut.clips!.list }, kind: "image" });
    expect(await errorOf(await startVoice())).toMatch(/carousel or picture post/);
    expect((await rowOf()).cut.clips!.voiceUpload).toBeUndefined();
    expect(r2.presignPut).not.toHaveBeenCalled();
  });

  it("is 404 for a member of another workspace and for a member off the brand list, and writes nothing", async () => {
    const before = await rowOf();
    as(b.user);
    expect((await startVoice()).status).toBe(404);
    as((await seedRestrictedStaff(db, a, "00000000-0000-4000-8000-0000000000cc")).user);
    expect((await startVoice()).status).toBe(404);
    expect(await rowOf()).toEqual(before);
    expect(r2.presignPut).not.toHaveBeenCalled();
  });
});

describe("Accept on a cloud cut", () => {
  const original = () => `https://r2.test/get/ws/${a.workspaceId}/library/${asset}-clip.mov?exp=3600&sig=secret`;

  it("with opening text only: renders the current clips with the text, keeps the stage, stores the choice", async () => {
    const before = await rowOf();
    const res = await accept({ hook: "Watch this", hookSeconds: "4", hookX: "40", hookY: "30" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { cut: Record<string, unknown> }).cut).toMatchObject({ rendering: expect.any(String), stage: "cut_review" });
    const row = await rowOf();
    const render = row.cut.clips!.render!;
    expect(lastJob()).toEqual({
      kind: "render",
      jobId: render.jobId,
      clips: [{ url: original(), in: 0, dur: 3, speed: 1, cropX: null, sound: false }, { url: original(), in: 5, dur: 3, speed: 1, cropX: null, sound: true }],
      audio: { url: `https://r2.test/get/${before.cut.preview}?exp=3600&sig=secret` },
      output: { url: `https://r2.test/put/${render.key}?exp=3600&sig=secret`, contentType: "video/mp4" },
      callbackUrl: "https://app.nekter.test/api/media/render",
      text: { value: "Watch this", seconds: 4, x: 40, y: 30 },
    });
    expect(render).toMatchObject({ accept: true, text: { value: "Watch this", seconds: 4, x: 40, y: 30 }, list: before.cut.clips!.list });
    expect(row.cut).toMatchObject({ stage: "cut_review", hook: "Watch this", hookBurned: "", hookSeconds: 4, hookPos: { x: 40, y: 30 }, preview: before.cut.preview });
    expect(JSON.stringify(row)).not.toContain("sig=secret");
  });

  it("with a voice-over only: the recording is checked and its link presigned from the row's own key", async () => {
    await startVoice();
    const key = (await rowOf()).cut.clips!.voiceUpload!.key;
    expect((await accept({ voice: "1" })).status).toBe(200);
    expect(r2.headObject).toHaveBeenCalledWith(key);
    const job = lastJob();
    expect(job.voice).toEqual({ url: `https://r2.test/get/${key}?exp=3600&sig=secret` });
    expect(job.text).toBeUndefined();
    const row = await rowOf();
    expect(row.cut.clips!.render).toMatchObject({ accept: true, voice: { key, sizeBytes: 4321, contentType: "audio/webm" } });
    expect(row.cut.clips!.voiceUpload).toBeUndefined();
  });

  it("with both", async () => {
    const job = await acceptWithVoice();
    expect(job).toMatchObject({ text: { value: "Watch this", seconds: 4, x: 40, y: 30 }, voice: { url: expect.stringContaining("-voice-") } });
  });

  it("taking burned text off renders with no text", async () => {
    await setCut({ hook: "Old", hookBurned: "Old", clips: { ...(await rowOf()).cut.clips!, burned: { value: "Old", seconds: 3, x: 50, y: 20 } } });
    expect((await accept({ hook: "" })).status).toBe(200);
    const job = lastJob();
    expect(job.text).toBeUndefined();
    expect((await rowOf()).cut.clips!.render).toMatchObject({ accept: true });
  });

  it("with nothing to render: no job, straight to Final review as before", async () => {
    await setCut({ hook: "Old", hookBurned: "Old", clips: { ...(await rowOf()).cut.clips!, burned: { value: "Old", seconds: 3, x: 50, y: 20 } } });
    expect((await accept({ hook: "Old", hookSeconds: "3", hookX: "50", hookY: "20" })).status).toBe(200);
    expect(worker.fetch).not.toHaveBeenCalled();
    expect((await rowOf()).cut.stage).toBe("final_review");
  });

  it("moving burned text renders it again", async () => {
    await setCut({ hook: "Old", hookBurned: "Old", clips: { ...(await rowOf()).cut.clips!, burned: { value: "Old", seconds: 3, x: 50, y: 20 } } });
    expect((await accept({ hook: "Old", hookSeconds: "3", hookX: "50", hookY: "60" })).status).toBe(200);
    expect(lastJob().text).toEqual({ value: "Old", seconds: 3, x: 50, y: 60 });
  });

  it("refuses a trim with text, a missing or short recording, a recording in the form, and changes nothing", async () => {
    const before = await rowOf();
    expect(await errorOf(await accept({ hook: "Hi", edits: JSON.stringify([{ from: 0, to: 4 }]) }))).toMatch(/Use Edit clips/);
    expect(await errorOf(await accept({ voice: "1" }))).toBe("Your recording did not arrive. Record it again.");
    expect(await errorOf(await accept({ voice: "1" }, new Blob(["audio"], { type: "audio/webm" })))).toMatch(/uploaded on its own first/);
    expect(await rowOf()).toEqual(before);
    await startVoice();
    r2.headObject.mockResolvedValueOnce({ size: 10, contentType: "audio/webm", etag: '"e"' });
    expect(await errorOf(await accept({ voice: "1" }))).toBe("Your recording did not arrive whole. Record it again.");
    r2.headObject.mockResolvedValueOnce(null);
    expect(await errorOf(await accept({ voice: "1" }))).toBe("Your recording did not arrive. Record it again.");
    expect(worker.fetch).not.toHaveBeenCalled();
    expect((await rowOf()).cut.clips!.render).toBeUndefined();
  });

  it("refuses plainly when cloud rendering is not set up", async () => {
    const url = process.env.CF_RENDER_URL;
    delete process.env.CF_RENDER_URL;
    try {
      expect(await errorOf(await accept({ hook: "Hi" }))).toMatch(/Cloud rendering is not set up/);
    } finally {
      process.env.CF_RENDER_URL = url;
    }
    expect((await rowOf()).cut.stage).toBe("cut_review");
  });

  it("clears the render when the container refuses the job; the cut stays in review", async () => {
    worker.fetch.mockResolvedValueOnce(new Response("No.", { status: 400 }));
    expect(await errorOf(await accept({ hook: "Hi" }))).toBe("The render service refused the job: No.");
    const row = await rowOf();
    expect(row.cut.clips!.render).toBe(null);
    expect(row.cut).toMatchObject({ stage: "cut_review", hook: "Hi", hookBurned: "" });
  });
});

describe("another workspace and a recording", () => {
  it("cannot accept on the cut, and its own cut never gets the other's recording", async () => {
    await startVoice();
    const before = await rowOf();
    as(b.user);
    expect((await accept({ voice: "1", hook: "taken over" })).status).toBe(404);
    expect((await voiceRoute(json("/api/reels/voice", "POST", { ref, contentType: "audio/webm", sizeBytes: 4321 }))).status).toBe(404);
    expect(await rowOf()).toEqual(before);
    expect(worker.fetch).not.toHaveBeenCalled();

    // B's own cut: without its own recording it is refused; with one, the job names B's key only.
    expect(await errorOf(await accept({ voice: "1" }, undefined, bRef))).toBe("Your recording did not arrive. Record it again.");
    expect((await voiceRoute(json("/api/reels/voice", "POST", { ref: bRef, contentType: "audio/webm", sizeBytes: 4321 }))).status).toBe(200);
    expect((await accept({ voice: "1" }, undefined, bRef)).status).toBe(200);
    const job = JSON.stringify(lastJob());
    expect(job).toContain(`ws/${b.workspaceId}/reels/${bRef}/v1-voice-`);
    expect(job).not.toContain(a.workspaceId);
    expect(job).not.toContain(before.cut.clips!.voiceUpload!.key);
  });
});

describe("the render callback after Accept", () => {
  it("lands confirmed text and voice: Final review, text burned in, voice mode, a media row for the recording, version + 1", async () => {
    const before = await rowOf();
    const job = await acceptWithVoice();
    const render = (await rowOf()).cut.clips!.render!;
    const res = await callback(ok(job.jobId as string, { text: true, voice: true }));
    expect(await res.json()).toMatchObject({ applied: true, rendered: true, version: 2 });
    const row = await rowOf();
    expect(row.version).toBe(2);
    expect(row.cut).toMatchObject({ stage: "final_review", mode: "voice", hook: "Watch this", hookBurned: "Watch this", hookSeconds: 4, hookPos: { x: 40, y: 30 }, preview: render.key, final: render.key });
    expect(row.cut.clips).toMatchObject({ burned: { value: "Watch this", seconds: 4, x: 40, y: 30 }, voice: render.voice, render: null });
    const media = await db.select().from(schema.mediaObjects).where(eq(schema.mediaObjects.r2Key, render.voice!.key));
    expect(media).toEqual([expect.objectContaining({ kind: "preview", sizeBytes: 4321, contentType: "audio/webm", workspaceId: a.workspaceId, brandId: a.brandId })]);
    expect(row.history).toEqual([expect.objectContaining({ version: 1, key: before.cut.preview })]);
    const cut = (JSON.parse(await listView()) as { cuts: Array<Record<string, unknown>> }).cuts.find((c) => c.ref === ref);
    expect(cut).toMatchObject({ stage: "final_review", recorded: true, textBurned: true, edited: true });
  });

  it("counts an unconfirmed render as failed: the old video stays and the cut stays in review with the choice saved", async () => {
    const before = await rowOf();
    const job = await acceptWithVoice();
    await callback(ok(job.jobId as string));
    const row = await rowOf();
    expect(row.version).toBe(1);
    expect(row.cut).toMatchObject({ stage: "cut_review", preview: before.cut.preview, hook: "Watch this", hookBurned: "" });
    expect(row.cut.clips).toMatchObject({ render: null, lastRender: { ok: false, error: "The render service needs its new version before it can add opening text or a voice-over." } });
    expect(row.cut.clips!.burned).toBeUndefined();
    const cut = (JSON.parse(await listView()) as { cuts: Array<Record<string, unknown>> }).cuts.find((c) => c.ref === ref);
    expect(cut).toMatchObject({ rendering: null, renderError: "The render service needs its new version before it can add opening text or a voice-over." });

    // The text confirmed but not the voice-over: still failed.
    const again = await acceptWithVoice();
    await callback(ok(again.jobId as string, { text: true }));
    expect((await rowOf()).cut.clips!.lastRender).toMatchObject({ ok: false });
  });

  it("keeps the old video on a failure, and ignores a superseded job", async () => {
    const job = await acceptWithVoice();
    await callback({ jobId: job.jobId, kind: "render", ok: false, error: "No audio." });
    let row = await rowOf();
    expect(row.cut).toMatchObject({ stage: "cut_review" });
    expect(row.cut.clips!.lastRender).toMatchObject({ ok: false, error: "The new video could not be rendered (No audio)." });
    const before = await rowOf();
    expect(await (await callback(ok(job.jobId as string, { text: true, voice: true }))).json()).toMatchObject({ applied: false });
    row = await rowOf();
    expect(row).toEqual(before);
  });

  it("a later Edit clips render carries the burned text and the voice-over", async () => {
    const job = await acceptWithVoice();
    await callback(ok(job.jobId as string, { text: true, voice: true }));
    const voiceKey = (await rowOf()).cut.clips!.voice!.key;
    // Sent back from Final review is with the editor; put it back in review to edit the clips.
    await setCut({ stage: "cut_review" });
    const res = await clipsPost(json("/api/reels/clips", "POST", { ref, clips: [{ file: asset, in: 0, dur: 3, speed: 1 }] }));
    expect(res.status).toBe(200);
    const edit = lastJob();
    expect(edit.text).toEqual({ value: "Watch this", seconds: 3, x: 40, y: 30 });
    expect(edit.voice).toEqual({ url: `https://r2.test/get/${voiceKey}?exp=3600&sig=secret` });
    // An older container that drops them fails the edit instead of losing them.
    await callback(ok(edit.jobId as string, { seconds: 3 }));
    const row = await rowOf();
    expect(row.version).toBe(2);
    expect(row.cut.clips!.lastRender).toMatchObject({ ok: false });
    expect(row.cut.clips!.burned).toMatchObject({ value: "Watch this" });
  });
});
