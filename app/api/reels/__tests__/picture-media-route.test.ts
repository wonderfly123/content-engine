/**
 * /api/reels/media with a picture piece's file names (slide-NN.jpg, thumb.jpg): the owner is redirected to a
 * short link for the key stored on THAT row; a name the row does not have, a picture name on a video row, and
 * another workspace's ref all read as 404, and a made-up name never reaches storage. In-memory database; R2 is mocked.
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
  return { current: null as unknown };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => state.current }));
const r2 = vi.hoisted(() => ({ presignGet: vi.fn((key: string, expires?: number, opts?: { downloadAs?: string }) => `https://r2.test/get/${key}?exp=${expires}${opts?.downloadAs ? `&name=${encodeURIComponent(opts.downloadAs)}` : ""}`) }));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));

import { GET as mediaRoute } from "../media/route";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let videoRef: string;
let pictureRef: string;
const as = (user: Access | null) => { state.current = user; };
const get = (ref: string, file: string) => mediaRoute(new NextRequest(`http://localhost/api/reels/media?ref=${ref}&file=${encodeURIComponent(file)}`));

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  videoRef = await seedReelCut(db, a, "Alpha");
  pictureRef = crypto.randomUUID();
  const base = `ws/${a.workspaceId}/reels/${pictureRef}/v1-${crypto.randomUUID()}`;
  const slide = (n: number) => ({ file: `slide-0${n}.jpg`, key: `${base}/slide-0${n}.jpg`, sizeBytes: 3000, mediaId: null, width: 1080, height: 1350 });
  await db.insert(schema.reelCuts).values({
    id: pictureRef,
    workspaceId: a.workspaceId,
    brandId: a.brandId,
    job: "alpha-job",
    cutId: "pictures",
    version: 1,
    status: "ready",
    uploadedBy: a.user.userId,
    cut: { id: "pictures", kind: "carousel", title: "Pics", seconds: 0, mode: "music", stage: "cut_review", preview: slide(1).key, final: slide(1).key, slides: [slide(1), slide(2)], thumb: { key: `${base}/thumb.jpg`, mediaId: null } },
  });
  as(a.user);
  vi.clearAllMocks();
});

const keyOf = async (n: string) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, pictureRef)))[0].cut.slides!.find((s) => s.file === n)!.key;

describe("GET /api/reels/media for a picture piece", () => {
  it("redirects the owner to a ten-minute link for the key stored on the row", async () => {
    const res = await get(pictureRef, "slide-02.jpg");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(`https://r2.test/get/${await keyOf("slide-02.jpg")}?exp=600`);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("serves thumb.jpg, and preview still works", async () => {
    const thumb = await get(pictureRef, "thumb.jpg");
    expect(thumb.status).toBe(302);
    expect(thumb.headers.get("Location")).toMatch(new RegExp(`^https://r2\\.test/get/ws/${a.workspaceId}/reels/${pictureRef}/v1-[0-9a-f-]{36}/thumb\\.jpg\\?exp=600$`));
    expect((await get(pictureRef, "preview")).headers.get("Location")).toContain("/slide-01.jpg");
  });

  it("is 404 for a name the row does not have, and nothing is signed", async () => {
    expect((await get(pictureRef, "slide-03.jpg")).status).toBe(404);
    expect((await get(pictureRef, "slide-10.jpg")).status).toBe(404);
    expect(r2.presignGet).not.toHaveBeenCalled();
  });

  it("is 400 for a name that is not a slide name, thumb or video file", async () => {
    for (const file of ["../thumb.jpg", "slide-11.jpg", "slide-00.jpg", "slide-01.png", ""]) expect((await get(pictureRef, file)).status).toBe(400);
    expect(r2.presignGet).not.toHaveBeenCalled();
  });

  it("is 404 for a picture name on a video row, while a video's preview and final keep working", async () => {
    expect((await get(videoRef, "slide-01.jpg")).status).toBe(404);
    expect((await get(videoRef, "thumb.jpg")).status).toBe(404);
    expect((await get(videoRef, "preview")).status).toBe(302);
    expect((await get(videoRef, "final")).status).toBe(302);
  });

  it("download=1 names a slide from the row's title, and is 404 for another workspace", async () => {
    const res = await mediaRoute(new NextRequest(`http://localhost/api/reels/media?ref=${pictureRef}&file=slide-02.jpg&download=1`));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("Location")!).searchParams.get("name")).toBe("Pics 02.jpg");
    as(b.user);
    expect((await mediaRoute(new NextRequest(`http://localhost/api/reels/media?ref=${pictureRef}&file=slide-02.jpg&download=1`))).status).toBe(404);
  });

  it("is 404 for a member of another workspace", async () => {
    as(b.user);
    expect((await get(pictureRef, "slide-01.jpg")).status).toBe(404);
    expect(r2.presignGet).not.toHaveBeenCalled();
  });
});
