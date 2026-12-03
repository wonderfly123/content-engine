/**
 * The reels routes with an uploaded cut (`ref`) and without one (today's disk path): a member who reaches the
 * brand works on its uploaded cuts without being platform admin; the disk jobs stay admin-only; a member of
 * another workspace, or one whose brand list leaves the brand out, gets 404 for the same ref. In-memory
 * database and a temporary jobs folder; R2 is mocked.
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
const r2 = vi.hoisted(() => ({ presignGet: vi.fn((key: string, expires?: number) => `https://r2.test/get/${key}?exp=${expires}`) }));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));

import { DELETE as unscheduleRoute, POST as scheduleRoute } from "../schedule/route";
import { POST as acceptRoute } from "../accept/route";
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
  // One disk job for brand "alpha", which only the platform admin may read.
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "reels-uploaded-"));
  process.env.VIDEO_JOBS_DIR = dir;
  await fs.mkdir(path.join(dir, "disk-job", "_cuts"), { recursive: true });
  await fs.writeFile(path.join(dir, "disk-job", "_cuts", "review.json"), JSON.stringify({ job: "disk-job", brand: "alpha", cuts: [{ id: "d1", title: "Disk cut", seconds: 30, mode: "music", stage: "cut_review", preview: "previews/d1.mp4" }] }));
  as(a.user);
  vi.clearAllMocks();
});
afterEach(async () => {
  if (previousDir === undefined) delete process.env.VIDEO_JOBS_DIR;
  else process.env.VIDEO_JOBS_DIR = previousDir;
  await fs.rm(dir, { recursive: true, force: true });
});

describe("GET /api/reels", () => {
  it("gives a member (not platform admin) the brand's uploaded cuts and no disk jobs, with no storage keys", async () => {
    const res = await listRoute(get(`/api/reels?brand=${a.slug}`));
    expect(res.status).toBe(200);
    const text = await res.text();
    const { cuts } = JSON.parse(text) as { cuts: Array<Record<string, unknown>> };
    expect(cuts).toEqual([expect.objectContaining({ source: "uploaded", ref, preview: "preview", brand: "alpha" })]);
    expect(text).not.toContain("ws/");
    expect(text).not.toContain("Beta");
  });

  it("adds the disk jobs for the platform admin, marked as disk", async () => {
    as({ ...a.user, role: "admin" });
    const { cuts } = (await (await listRoute(get(`/api/reels?brand=${a.slug}`))).json()) as { cuts: Array<Record<string, unknown>> };
    expect(cuts.map((c) => [c.source, c.id])).toEqual([["disk", "d1"], ["uploaded", "cut-1"]]);
    expect(cuts[0].ref).toBeUndefined();
  });

  it("without a brand, stays the admin's disk listing (404 for anyone else)", async () => {
    expect((await listRoute(get("/api/reels"))).status).toBe(404);
    as({ ...a.user, role: "admin" });
    const { cuts } = (await (await listRoute(get("/api/reels"))).json()) as { cuts: Array<Record<string, unknown>> };
    expect(cuts.map((c) => [c.source, c.id])).toEqual([["disk", "d1"]]);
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

  it("answers a clear 400 where an uploaded cut has nothing to offer", async () => {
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

  it("does not open the disk path: a ref with a disk job's name is still an uploaded-cut request", async () => {
    as({ ...a.user, role: "admin" });
    const res = await patchRoute(json("/api/reels", "PATCH", { ref: "disk-job", job: "disk-job", id: "d1", action: "save_caption", caption: "x" }));
    expect(res.status).toBe(404);
    const manifest = JSON.parse(await fs.readFile(path.join(dir, "disk-job", "_cuts", "review.json"), "utf8")) as { cuts: Array<{ caption?: string }> };
    expect(manifest.cuts[0].caption).toBeUndefined();
  });
});
