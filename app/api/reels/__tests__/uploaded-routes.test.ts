/**
 * The reels routes with a cut a teammate uploaded (`ref`, no local files): a member who reaches the brand works
 * on it without being platform admin; a member of another workspace, or one whose brand list leaves the brand
 * out, gets 404 for the same ref. Uploaded without a clip list, the cut offers no Edit clips. In-memory database and a
 * temporary jobs folder; R2 is mocked.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedReelCut, seedRestrictedStaff, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import type { Access } from "@/lib/auth/access";
import * as schema from "@/lib/db/schema";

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
const r2 = vi.hoisted(() => ({ presignGet: vi.fn((key: string, expires?: number, opts?: { downloadAs?: string }) => `https://r2.test/get/${key}?exp=${expires}${opts?.downloadAs ? `&response-content-disposition=${encodeURIComponent(`attachment; filename="${opts.downloadAs}"`)}` : ""}`) }));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));

import { DELETE as unscheduleRoute, POST as scheduleRoute } from "../schedule/route";
import { POST as acceptRoute } from "../accept/route";
import { downloadName } from "@/lib/reels/download-name";
import { pictureAcceptForm } from "@/components/reels/picture-logic";
import { GET as clipsRoute } from "../clips/route";
import { GET as mediaRoute } from "../media/route";
import { GET as listRoute, PATCH as patchRoute } from "../route";
import { POST as voiceScriptRoute } from "../voice-script/route";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let ref: string;
let dir: string;
const previousDir = process.env.VIDEO_JOBS_DIR;
const as = (user: Access | null) => { state.current = user; };
const json = (url: string, method: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const get = (url: string) => new NextRequest(`http://localhost${url}`);
const rowOf = async () => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref)))[0];

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  ref = await seedReelCut(db, a, "Alpha");
  await seedReelCut(db, b, "Beta");
  // A job folder with the uploaded cut's job name: without `cut.local` on the row it does not count.
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "reels-uploaded-"));
  process.env.VIDEO_JOBS_DIR = dir;
  await fs.mkdir(path.join(dir, "alpha-job", "_cuts"), { recursive: true });
  as(a.user);
  vi.clearAllMocks();
});
afterEach(async () => {
  if (previousDir === undefined) delete process.env.VIDEO_JOBS_DIR;
  else process.env.VIDEO_JOBS_DIR = previousDir;
  await fs.rm(dir, { recursive: true, force: true });
});

describe("GET /api/reels", () => {
  it("gives a member (not platform admin) the brand's cuts, one each, with no storage keys", async () => {
    const res = await listRoute(get(`/api/reels?brand=${a.slug}`));
    expect(res.status).toBe(200);
    const text = await res.text();
    const { cuts } = JSON.parse(text) as { cuts: Array<Record<string, unknown>> };
    expect(cuts).toEqual([expect.objectContaining({ ref, preview: "preview", brand: "alpha", local: false, clips: false, localOrigin: false })]);
    expect(text).not.toContain("ws/");
    expect(text).not.toContain("Beta");
  });

  it("gives the platform admin the same single tile: an uploaded cut has no local files even where its job folder exists", async () => {
    as({ ...a.user, role: "support" });
    const { cuts } = (await (await listRoute(get(`/api/reels?brand=${a.slug}`))).json()) as { cuts: Array<Record<string, unknown>> };
    expect(cuts.map((c) => [c.ref, c.local, c.clips])).toEqual([[ref, false, false]]);
  });

  it("needs a brand (404 without one, for everyone)", async () => {
    expect((await listRoute(get("/api/reels"))).status).toBe(404);
    as({ ...a.user, role: "support" });
    expect((await listRoute(get("/api/reels"))).status).toBe(404);
  });

  it("answers 404 for a brand of another workspace, and for a brand left off a member's brand list", async () => {
    expect((await listRoute(get(`/api/reels?brand=${b.slug}`))).status).toBe(404);
    const partner = await seedRestrictedStaff(db, a, "00000000-0000-4000-8000-0000000000cc");
    as(partner.user);
    expect((await listRoute(get(`/api/reels?brand=${a.slug}`))).status).toBe(404);
  });
});

describe("a ref is checked against the row's brand", () => {
  it("lets a member review: note, trim and accept, then schedule and unschedule", async () => {
    const sent = await patchRoute(json("/api/reels", "PATCH", { ref, action: "request_changes", note: "Shorter" }));
    expect(sent.status).toBe(200);
    expect((await rowOf()).cut).toMatchObject({ note: "Shorter", changesRequested: true });

    const form = new FormData();
    for (const [k, v] of Object.entries({ ref, voice: "0", hook: "" })) form.set(k, v);
    const accepted = await acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }));
    expect(accepted.status).toBe(200);
    expect((await rowOf()).cut.stage).toBe("final_review");

    const when = new Date(Date.now() + 86_400_000).toISOString();
    const scheduled = await scheduleRoute(json("/api/reels/schedule", "POST", { ref, caption: "Go", when, mode: "normal", coverAt: 1, hook: "" }));
    expect(scheduled.status).toBe(200);
    expect((await rowOf()).cut).toMatchObject({ stage: "scheduled", trial: null });

    const off = await unscheduleRoute(json("/api/reels/schedule", "DELETE", { ref }));
    expect(off.status).toBe(200);
    expect((await rowOf()).cut.stage).toBe("final_review");
  });

  it("stores collaborators on the draft and the cut, and refuses a bad list or a Story with collaborators", async () => {
    await db.update(schema.reelCuts).set({ cut: { ...(await rowOf()).cut, stage: "final_review", final: "ws/w/p/final.mp4", seconds: 20 } }).where(eq(schema.reelCuts.id, ref));
    const when = new Date(Date.now() + 86_400_000).toISOString();
    const base = { ref, caption: "Go", when, mode: "normal", coverAt: 1, hook: "" };

    for (const bad of [["no way!"], ["a", "b", "c", "d"]]) {
      const refused = await scheduleRoute(json("/api/reels/schedule", "POST", { ...base, collaborators: bad }));
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { error: string }).error).toMatch(/Instagram/);
    }
    const story = await scheduleRoute(json("/api/reels/schedule", "POST", { ...base, mode: "story", collaborators: ["a"] }));
    expect(story.status).toBe(400);
    expect(((await story.json()) as { error: string }).error).toMatch(/Story can't have collaborators/);
    expect((await rowOf()).cut.stage).toBe("final_review");

    const ok = await scheduleRoute(json("/api/reels/schedule", "POST", { ...base, collaborators: ["@Alice", " bob "] }));
    expect(ok.status).toBe(200);
    const cut = (await rowOf()).cut;
    expect(cut).toMatchObject({ stage: "scheduled", collaborators: ["alice", "bob"] });
    const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.id, (await db.select().from(schema.posts).where(eq(schema.posts.id, cut.postId!)))[0].draftId));
    expect(draft.metaJson).toMatchObject({ collaborators: ["alice", "bob"] });
  });

  it("accepts a carousel from the first review with the form its Accept button sends", async () => {
    const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
    const slides = [1, 2].map((n) => ({ file: `slide-0${n}.jpg`, key: `ws/w/p/slide-0${n}.jpg`, sizeBytes: 10, mediaId: null, width: 1080, height: 1350 }));
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, stage: "cut_review", kind: "carousel", slides, seconds: 0 } }).where(eq(schema.reelCuts.id, ref));
    const accepted = await acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: pictureAcceptForm({ ref }) }));
    expect(accepted.status).toBe(200);
    expect((await rowOf()).cut.stage).toBe("final_review");
  });

  it("schedules a picture piece with only ref, caption and when; a video without mode and cover is still refused", async () => {
    const when = new Date(Date.now() + 86_400_000).toISOString();
    const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
    const slides = [1, 2].map((n) => ({ file: `slide-0${n}.jpg`, key: `ws/w/p/slide-0${n}.jpg`, sizeBytes: 10, mediaId: null, width: 1080, height: 1350 }));
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, stage: "final_review", kind: "carousel", slides, seconds: 0 } }).where(eq(schema.reelCuts.id, ref));
    const linksBefore = (await db.select().from(schema.draftAssets)).length;
    const scheduled = await scheduleRoute(json("/api/reels/schedule", "POST", { ref, caption: "Swipe", when }));
    expect(scheduled.status).toBe(200);
    expect((await rowOf()).cut).toMatchObject({ stage: "scheduled", caption: "Swipe" });
    expect((await db.select().from(schema.draftAssets)).length - linksBefore).toBe(2);

    await db.update(schema.reelCuts).set({ cut: { ...row.cut, stage: "final_review" } }).where(eq(schema.reelCuts.id, ref));
    const refused = await scheduleRoute(json("/api/reels/schedule", "POST", { ref, caption: "Go", when }));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "invalid request" });
    expect((await rowOf()).cut.stage).toBe("final_review");
  });

  it("keeps a caption saved in the first review through accept, with or without a trim", async () => {
    const saveCaption = await patchRoute(json("/api/reels", "PATCH", { ref, action: "save_caption", caption: "  Caption from review  " }));
    expect(saveCaption.status).toBe(200);
    expect((await rowOf()).cut.caption).toBe("Caption from review");

    const form = new FormData();
    for (const [k, v] of Object.entries({ ref, voice: "0", hook: "", edits: JSON.stringify([{ from: 0, to: 5 }]) })) form.set(k, v);
    const accepted = await acceptRoute(new NextRequest("http://localhost/api/reels/accept", { method: "POST", body: form }));
    expect(accepted.status).toBe(200);
    expect((await rowOf()).cut).toMatchObject({ stage: "editing", caption: "Caption from review" });
  });

  it("refuses a caption over 2200 characters and leaves the saved one", async () => {
    await patchRoute(json("/api/reels", "PATCH", { ref, action: "save_caption", caption: "Short" }));
    const res = await patchRoute(json("/api/reels", "PATCH", { ref, action: "save_caption", caption: "x".repeat(2201) }));
    expect(res.status).toBe(400);
    expect((await rowOf()).cut.caption).toBe("Short");
  });

  it("redirects media to a short link made for the request", async () => {
    const res = await mediaRoute(get(`/api/reels/media?ref=${ref}&file=preview`));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`https://r2.test/get/${(await rowOf()).cut.preview}?exp=600`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await mediaRoute(get(`/api/reels/media?ref=${ref}&file=../x`))).status).toBe(400);
  });

  it("download=1 redirects to an attachment link named from the row; without it the link has no content-disposition", async () => {
    const row = await rowOf();
    const res = await mediaRoute(get(`/api/reels/media?ref=${ref}&file=preview&download=1`));
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("location")!);
    expect(url.searchParams.get("response-content-disposition")).toBe(`attachment; filename="${downloadName({ title: row.cut.title, version: row.version, file: "preview" })}"`);
    expect(url.searchParams.get("response-content-disposition")).toMatch(/^attachment; filename="[^"]+ v\d+\.mp4"$/);
    const plain = await mediaRoute(get(`/api/reels/media?ref=${ref}&file=preview`));
    expect(plain.headers.get("location")).not.toContain("content-disposition");
    // Only the exact value 1 turns it on.
    expect((await mediaRoute(get(`/api/reels/media?ref=${ref}&file=preview&download=true`))).headers.get("location")).not.toContain("content-disposition");
  });

  it("download=1 is 400 for footage, sound and the cover photo", async () => {
    for (const q of ["footage=1&file=preview", "file=audio", "file=voice", "file=cover-photo"]) {
      expect((await mediaRoute(get(`/api/reels/media?ref=${ref}&${q}&download=1`))).status).toBe(400);
    }
  });

  it("answers a clear 400 where an uploaded cut has nothing to offer: Edit clips needs a clip list stored with the upload", async () => {
    // Uploaded without `clips`: no cloud clip list, so no Edit clips (a cut uploaded with one: cloud-routes.test.ts).
    expect((await rowOf()).cut.clips).toBeUndefined();
    const { cuts } = (await (await listRoute(get(`/api/reels?brand=${a.slug}`))).json()) as { cuts: Array<Record<string, unknown>> };
    expect(cuts[0]).toMatchObject({ clips: false, cloudClips: false, rendering: null, clipsReady: true });
    const clips = await clipsRoute(get(`/api/reels/clips?ref=${ref}`));
    expect(clips.status).toBe(400);
    expect(((await clips.json()) as { error: string }).error).toMatch(/Edit clips is not available/);
    expect((await voiceScriptRoute(json("/api/reels/voice-script", "POST", { ref }))).status).toBe(400);
  });

  it("is 404 for a member of another workspace, for someone off the brand list, and for no one signed in, and changes nothing", async () => {
    const before = await rowOf();
    const attempts = () => [
      patchRoute(json("/api/reels", "PATCH", { ref, action: "save_caption", caption: "taken over" })),
      mediaRoute(get(`/api/reels/media?ref=${ref}&file=preview`)),
      mediaRoute(get(`/api/reels/media?ref=${ref}&file=preview&download=1`)),
      clipsRoute(get(`/api/reels/clips?ref=${ref}`)),
      unscheduleRoute(json("/api/reels/schedule", "DELETE", { ref })),
    ];
    as(b.user);
    for (const res of await Promise.all(attempts())) expect(res.status).toBe(404);
    as((await seedRestrictedStaff(db, a, "00000000-0000-4000-8000-0000000000cc")).user);
    for (const res of await Promise.all(attempts())) expect(res.status).toBe(404);
    as(null);
    for (const res of await Promise.all(attempts())) expect(res.status).toBe(401);
    expect(await rowOf()).toEqual(before);
    expect(r2.presignGet).not.toHaveBeenCalled();
  });

  it("has no job+id form any more: a request without a valid ref is 404, even for the platform admin", async () => {
    as({ ...a.user, role: "support" });
    expect((await patchRoute(json("/api/reels", "PATCH", { ref: "alpha-job", action: "save_caption", caption: "x" }))).status).toBe(404);
    expect((await patchRoute(json("/api/reels", "PATCH", { job: "alpha-job", id: "cut-1", action: "save_caption", caption: "x" }))).status).toBe(404);
    expect((await rowOf()).cut.caption).toBe("Alpha uploaded caption");
  });
});
