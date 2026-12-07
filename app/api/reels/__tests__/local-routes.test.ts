/**
 * One row, two servers. A cut whose `cut.local` names files on the owner's machine:
 *   - on a server that has the files, for the platform admin: the full review (voice-over, opening text, clip
 *     notes, Edit clips), and a clip save replaces the cloud copy of the preview without resetting review;
 *   - on a server without the files (or for a member who is not platform admin): the uploaded-cut behaviour and
 *     the plain refusals, and the media route redirects to R2.
 * State written by either caller is what the other reads. In-memory database, a temporary jobs folder, R2 and
 * ffmpeg mocked.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedRestrictedStaff, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";
import { rowById, seedLocalCut, useJobsDir } from "./local-world";

const state = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  return { current: null as unknown };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));
const r2 = vi.hoisted(() => ({
  presignGet: vi.fn((key: string, expires?: number) => `https://r2.test/get/${key}?exp=${expires}`),
  putObjectFile: vi.fn(async (_key: string, _file: string, _type: string) => ({ size: 1 })),
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));
const render = vi.hoisted(() => ({
  sourceDuration: vi.fn(async () => 60),
  renderClips: vi.fn(async (_root: string, _clips: unknown, out: string) => { (await import("node:fs")).writeFileSync(out, "re-rendered"); }),
  writeThumb: vi.fn(async (_src: string, _at: number, out: string) => { (await import("node:fs")).writeFileSync(out, "jpg"); }),
  sampleFrames: vi.fn(async () => []),
}));
vi.mock("@/lib/reels/render", () => render);

import { POST as acceptRoute } from "../accept/route";
import { GET as clipsGet, POST as clipsPost } from "../clips/route";
import { GET as mediaRoute } from "../media/route";
import { GET as listRoute, PATCH as patchRoute } from "../route";
import { GET as thumbRoute } from "../thumb/route";
import { POST as voiceAiRoute } from "../voice-ai/route";
import { POST as voiceScriptRoute } from "../voice-script/route";

let db: TestDb;
let a: Seeded;
let ref: string;
let jobs: Awaited<ReturnType<typeof useJobsDir>>;
const admin = () => { state.current = { ...a.user, role: "support" } satisfies Access; };
const member = () => { state.current = a.user; };
const json = (url: string, method: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const get = (url: string) => new NextRequest(`http://localhost${url}`);
const row = () => rowById(db, ref);
const listed = async () => ((await (await listRoute(get(`/api/reels?brand=${a.slug}`))).json()) as { cuts: Array<Record<string, unknown>> }).cuts;
const clips = [{ file: "footage/one.mov", in: 2, dur: 2, speed: 1 }];

function accept(fields: Record<string, string>, audio?: Blob): Promise<Response> {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ref, voice: "0", hook: "", ...fields })) form.set(k, v);
  if (audio) form.set("audio", audio, "voiceover");
  return acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }));
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  jobs = await useJobsDir("reels-local-");
  ref = await seedLocalCut(db, a, { cut: { hookOptions: ["Watch this"], note: "earlier" } });
  vi.clearAllMocks();
  admin();
});
afterEach(async () => {
  await jobs.restore();
});

describe("on the machine that has the files, as platform admin", () => {
  it("lists the cut once, with what it offers here and no paths or keys", async () => {
    const text = JSON.stringify(await listed());
    const cuts = JSON.parse(text) as Array<Record<string, unknown>>;
    expect(cuts).toEqual([expect.objectContaining({ ref, local: true, clips: true, localOrigin: true, edited: false, recorded: false, preview: "preview" })]);
    expect(text).not.toMatch(/previews\/|edl\/|ws\//);
  });

  it("accepts with a voice-over and opening text", async () => {
    const res = await accept({ voice: "1", hook: "Watch this", hookSeconds: "4", hookX: "50", hookY: "30" }, new Blob(["audio"], { type: "audio/webm" }));
    expect(res.status).toBe(200);
    expect((await row()).cut).toMatchObject({ stage: "editing", mode: "voice", hook: "Watch this", hookSeconds: 4, hookPos: { x: 50, y: 30 }, local: { voiceover: "vo/a-take1.webm" } });
  });

  it("pins clip notes to the clip list", async () => {
    const res = await patchRoute(json("/api/reels", "PATCH", { ref, action: "request_changes", note: "", clipNotes: [{ clip: 1, from: 0, to: 3, text: "Hold longer" }] }));
    expect(res.status).toBe(200);
    expect((await row()).cut.clipNotes).toEqual([expect.objectContaining({ clip: 1, file: "footage/one.mov", text: "Hold longer" })]);
  });

  it("saving clips re-renders, uploads the new preview as the cloud copy, and keeps the review state", async () => {
    const before = await row();
    const res = await clipsPost(json("/api/reels/clips", "POST", { ref, clips }));
    expect(res.status).toBe(200);
    const after = await row();
    expect(after.cut.local).toMatchObject({ preview: "previews/app/a-edit1.mp4", edl: "edl/app/a-edit1.tsv", original: { preview: "previews/a.mp4", edl: "edl/a.tsv" } });
    expect(after.cut.local?.uploaded?.preview).toMatchObject({ path: "previews/app/a-edit1.mp4", size: "re-rendered".length });
    expect(after.version).toBe(2);
    expect(after.cut.preview).not.toBe(before.cut.preview);
    expect(r2.putObjectFile).toHaveBeenCalledWith(after.cut.preview, path.join(jobs.dir, "demo", "_cuts", "previews/app/a-edit1.mp4"), "video/mp4");
    // The old key is still the finished file's, so it is not history yet.
    expect(after.cut.final).toBe(before.cut.final);
    expect(after.history).toEqual([]);
    expect(after.cut.cloudStale).toBeUndefined();
    expect(after.cut).toMatchObject({ stage: "cut_review", note: "earlier" });
    const media = await db.select().from(schema.mediaObjects).where(eq(schema.mediaObjects.r2Key, after.cut.preview));
    expect(media).toHaveLength(1);
    expect(((await res.json()) as { cut: Record<string, unknown> }).cut).toMatchObject({ edited: true, version: 2 });

    // Back to the original: uploaded again, the edit's key goes to history.
    expect((await clipsPost(json("/api/reels/clips", "POST", { ref, revert: true }))).status).toBe(200);
    const reverted = await row();
    expect(reverted.cut.local).toMatchObject({ preview: "previews/a.mp4", edl: "edl/a.tsv" });
    expect(reverted.cut.local?.original).toBeUndefined();
    expect(reverted.version).toBe(3);
    expect(reverted.history.map((h) => h.key)).toEqual([after.cut.preview]);
  });

  it("records a stale cloud copy when the upload fails, and the local edit stands", async () => {
    const before = await row();
    r2.putObjectFile.mockRejectedValueOnce(new Error("network down"));
    const res = await clipsPost(json("/api/reels/clips", "POST", { ref, clips }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { cloud: string }).cloud).toMatch(/not uploaded: network down/);
    const after = await row();
    expect(after.cut.local?.preview).toBe("previews/app/a-edit1.mp4");
    expect(after.cut.preview).toBe(before.cut.preview);
    expect(after.version).toBe(1);
    expect(after.cut.cloudStale).toMatchObject({ preview: true, error: "network down" });
    expect((await listed())[0]).toMatchObject({ cloudStale: true });
  });

  it("plays the cut from its R2 copy, and serves the clip's footage from the drive", async () => {
    // The cut has a current copy in R2, so it plays from there rather than streaming from the footage drive.
    const res = await mediaRoute(get(`/api/reels/media?ref=${ref}&file=preview`));
    expect([302, 307]).toContain(res.status);
    expect(r2.presignGet).toHaveBeenCalledTimes(1);
    vi.mocked(r2.presignGet).mockClear();
    await fs.mkdir(path.join(jobs.dir, "demo", "footage"), { recursive: true });
    await fs.writeFile(path.join(jobs.dir, "demo", "footage", "one.mov"), "footage");
    const footage = await mediaRoute(get(`/api/reels/media?ref=${ref}&footage=1&file=footage/one.mov`));
    expect(footage.status).toBe(200);
    expect((await mediaRoute(get(`/api/reels/media?ref=${ref}&footage=1&file=../../../etc/passwd`))).status).toBe(400);
    expect(r2.presignGet).not.toHaveBeenCalled();
  });
});

describe("the same row where the files are not", () => {
  const cloudOnly = async () => {
    await fs.rm(path.join(jobs.dir, "demo"), { recursive: true, force: true });
  };

  it("on a server without the job folder: uploaded-cut behaviour and plain refusals", async () => {
    await cloudOnly();
    expect((await listed())[0]).toMatchObject({ local: false, clips: false, localOrigin: true });
    const voice = await accept({ voice: "1" }, new Blob(["audio"], { type: "audio/webm" }));
    expect(voice.status).toBe(400);
    expect(((await voice.json()) as { error: string }).error).toMatch(/voice-over cannot be added/);
    expect((await accept({ hook: "Watch this" })).status).toBe(400);
    expect(((await (await clipsGet(get(`/api/reels/clips?ref=${ref}`))).json()) as { error: string }).error).toMatch(/Edit clips is not available/);
    expect((await clipsPost(json("/api/reels/clips", "POST", { ref, clips }))).status).toBe(400);
    expect((await voiceAiRoute(json("/api/reels/voice-ai", "POST", { ref, text: "Hello." }))).status).toBe(400);
    expect((await voiceScriptRoute(json("/api/reels/voice-script", "POST", { ref }))).status).toBe(400);
    expect((await thumbRoute(get(`/api/reels/thumb?ref=${ref}&file=footage/one.mov&t=1`))).status).toBe(400);
    const media = await mediaRoute(get(`/api/reels/media?ref=${ref}&file=preview`));
    expect(media.status).toBe(302);
    expect(media.headers.get("location")).toContain((await row()).cut.preview);
    // What it can do: accept as is (the text already on the video goes back unchanged).
    expect((await accept({})).status).toBe(200);
    expect((await row()).cut.stage).toBe("final_review");
    expect(render.renderClips).not.toHaveBeenCalled();
  });

  it("a member who is not platform admin never reaches the local files, even on the machine that has them", async () => {
    member();
    expect((await listed())[0]).toMatchObject({ local: false, clips: false });
    expect((await accept({ voice: "1" }, new Blob(["audio"], { type: "audio/webm" }))).status).toBe(400);
    expect((await clipsGet(get(`/api/reels/clips?ref=${ref}`))).status).toBe(400);
    expect((await clipsPost(json("/api/reels/clips", "POST", { ref, clips }))).status).toBe(400);
    expect((await mediaRoute(get(`/api/reels/media?ref=${ref}&footage=1&file=footage/one.mov`))).status).toBe(404);
    expect((await mediaRoute(get(`/api/reels/media?ref=${ref}&file=preview`))).status).toBe(302);
    expect((await thumbRoute(get(`/api/reels/thumb?ref=${ref}&file=footage/one.mov&t=1`))).status).toBe(400);
    expect((await patchRoute(json("/api/reels", "PATCH", { ref, action: "request_changes", clipNotes: [{ clip: 1, from: 0, to: 3, text: "x" }] }))).status).toBe(400);
    await expect(fs.stat(path.join(jobs.dir, "demo", "_cuts", "vo"))).rejects.toThrow();
    expect(render.renderClips).not.toHaveBeenCalled();
    expect(r2.putObjectFile).not.toHaveBeenCalled();
  });

  it("someone off the brand gets 404 for the same ref", async () => {
    state.current = (await seedRestrictedStaff(db, a, "00000000-0000-4000-8000-0000000000cc")).user;
    expect((await clipsGet(get(`/api/reels/clips?ref=${ref}`))).status).toBe(404);
    expect((await mediaRoute(get(`/api/reels/media?ref=${ref}&file=preview`))).status).toBe(404);
  });
});

describe("one record", () => {
  it("what the admin writes on the owner's machine is what a member reads elsewhere, and back", async () => {
    await patchRoute(json("/api/reels", "PATCH", { ref, action: "save_caption", caption: "From the studio" }));
    await patchRoute(json("/api/reels", "PATCH", { ref, action: "request_changes", note: "Tighter", clipNotes: [{ clip: 2, from: 3, to: 4.5, text: "Cut this" }] }));
    member();
    const seen = (await listed())[0];
    expect(seen).toMatchObject({ caption: "From the studio", note: "Tighter", changesRequested: true });
    expect(seen.clipNotes).toEqual([expect.objectContaining({ clip: 2, text: "Cut this" })]);
    await patchRoute(json("/api/reels", "PATCH", { ref, action: "request_changes", note: "Brighter" }));
    admin();
    expect((await listed())[0]).toMatchObject({ note: "Tighter\nBrighter", local: true });
  });
});
