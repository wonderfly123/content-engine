/**
 * Uploading a photo Story (shape "story", lib/reels/picture-uploads.ts): exactly one 9:16 picture, the stored frame that
 * makes it a Story, and a tall picture sent without the shape staying a 4:5 post. In-memory database; R2 is faked.
 */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  delete process.env.APP_URL;
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
const store = vi.hoisted(() => new Map<string, { size: number; bytes: Buffer }>());
const room = vi.hoisted(() => ({ full: false }));
const r2 = vi.hoisted(() => ({
  presignPut: vi.fn((key: string, expires?: number) => `https://r2.test/put/${key}?exp=${expires}`),
  presignGet: vi.fn((key: string) => `https://r2.test/get/${key}`),
  headObject: vi.fn(async (key: string): Promise<{ size: number; contentType: string; etag: string } | null> => {
    const f = store.get(key);
    return f ? { size: f.size, contentType: "image/jpeg", etag: '"e"' } : null;
  }),
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));
vi.mock("@/lib/limits/storage", async () => {
  const actual = await vi.importActual<typeof import("@/lib/limits/storage")>("@/lib/limits/storage");
  return { ...actual, storageRoom: async (ws: string) => (room.full ? { usedBytes: 10, limitBytes: 10, full: true } : actual.storageRoom(ws)) };
});

import type { BrandAccess } from "@/lib/editor/external-cut";
import type { ToolContext } from "@/lib/mcp/run-tool";
import { listCutsTool } from "@/lib/mcp/tools/reels";
import { finishPictureUpload, startPictureUpload, type PictureDeps, type StartPictureUploadInput } from "@/lib/reels/picture-uploads";
import { planAdd } from "@/lib/reels/slide-pictures";
import { listUploadedCuts } from "@/lib/reels/stores/cloud";

let db: TestDb;
let a: Seeded;
const accessOf = (s: Seeded): BrandAccess => ({ workspaceId: s.workspaceId, brandId: s.brandId, userId: s.user.userId });
const scopeOf = (s: Seeded) => ({ workspaceId: s.workspaceId, brandId: s.brandId, slug: s.slug });
const ctxOf = (s: Seeded): ToolContext => ({ user: s.user, workspaceId: s.workspaceId, role: "organization_admin", level: "write", brand: { id: s.brandId, slug: s.slug, name: "x", workspaceId: s.workspaceId, role: "organization_admin" } });
const rowOf = async (id: string) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id)))[0];

// Hand-built JPEGs: SOI, a JFIF segment, optional extra segments, a frame header (SOF0), padding and a scan marker.
const u16 = (n: number) => Buffer.from([(n >> 8) & 0xff, n & 0xff]);
const segment = (marker: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, marker]), u16(body.length + 2), body]);
const jfif = segment(0xe0, Buffer.concat([Buffer.from("JFIF\0"), Buffer.alloc(9)]));
function jpeg(width: number, height: number, opts: { extra?: Buffer; pad?: number; noSize?: boolean } = {}): Buffer {
  const sof = segment(0xc0, Buffer.concat([Buffer.from([8]), u16(height), u16(width), Buffer.from([1, 1, 0x11, 0])]));
  return Buffer.concat([Buffer.from([0xff, 0xd8]), jfif, opts.extra ?? Buffer.alloc(0), opts.noSize ? Buffer.alloc(0) : sof, Buffer.from([0xff, 0xda, 0, 2]), Buffer.alloc(opts.pad ?? 3000, 7)]);
}
const deps: PictureDeps = { readHead: async (key, bytes) => (store.get(key)?.bytes ?? Buffer.alloc(0)).subarray(0, bytes) };
const keyOf = (url: string) => url.replace(/^https:\/\/r2\.test\/put\//, "").replace(/\?exp=\d+$/, "");

interface Begun {
  started: Awaited<ReturnType<typeof startPictureUpload>>;
  keys: Record<string, string>;
}
/** Starts an upload of `n` good slides (1080x1350, each a different size) and puts the files in the fake bucket; `over` replaces files by name. */
async function begin(n: number, over: Record<string, { bytes?: Buffer; size?: number } | null> = {}, extra: Partial<StartPictureUploadInput> = {}, s = a): Promise<Begun> {
  const good = (i: number) => jpeg(1080, 1350, { pad: 3000 + i * 10 });
  const declared = Array.from({ length: n }, (_, i) => (over[`slide-0${i + 1}.jpg`]?.bytes ?? good(i)).length);
  const started = await startPictureUpload(accessOf(s), { title: "Beach day", slideSizes: declared, caption: "Sunny", job: "alpha-2026-12-01-beach", cutId: "post-a", ...extra });
  const keys: Record<string, string> = {};
  for (const f of started.files) {
    keys[f.file] = keyOf(f.uploadUrl);
    const o = over[f.file];
    if (o === null) continue; // not uploaded
    const i = Number(/slide-0?(\d+)/.exec(f.file)?.[1] ?? 0) - 1;
    const bytes = o?.bytes ?? (f.file === "thumb.jpg" ? jpeg(512, 640, { pad: 1000 }) : good(i));
    store.set(keys[f.file], { size: o?.size ?? bytes.length, bytes });
  }
  return { started, keys };
}
const done = async (n: number, over: Parameters<typeof begin>[1] = {}, extra: Partial<StartPictureUploadInput> = {}) => {
  const b0 = await begin(n, over, extra);
  return { ...b0, finished: await finishPictureUpload(accessOf(a), b0.started.cutRef, deps) };
};

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  store.clear();
  room.full = false;
  vi.clearAllMocks();
});

describe("a photo Story", () => {
  const tall = (pad = 3000) => jpeg(1080, 1920, { pad });
  const story = (bytes = tall()) => done(1, { "slide-01.jpg": { bytes } }, { shape: "story" });

  it("uploads one 9:16 picture: the frame is stored, the commands cut to it, and list_cuts says it is a Story", async () => {
    const { started, finished } = await story();
    expect(finished).toMatchObject({ kind: "image", slideCount: 1 });
    expect(started.prepare[0]).toContain("scale=1080:1920:force_original_aspect_ratio=increase");
    expect(started.prepare[1]).toContain("crop=512:910");
    expect((await rowOf(started.cutRef)).cut.postFrame).toEqual({ width: 1080, height: 1920 });
    const [view] = await listUploadedCuts(scopeOf(a));
    expect(view.slideSize).toEqual({ width: 1080, height: 1920 });
    const listed = await listCutsTool.handler({ brand: a.slug } as never, ctxOf(a));
    expect(JSON.stringify(listed)).toContain("story");
    expect(JSON.stringify(listed)).toMatch(/story\\?":\s*true/);
  });

  it("is refused with two pictures, and with a picture smaller than the frame", async () => {
    await expect(startPictureUpload(accessOf(a), { title: "Two", slideSizes: [100, 100], shape: "story" })).rejects.toThrow(/one picture/);
    await expect(done(1, { "slide-01.jpg": { bytes: jpeg(1080, 1350) } }, { shape: "story" })).rejects.toThrow(/does not fit the story post \(1080 by 1920\)/);
  });

  it("takes no added picture in review", async () => {
    const { started } = await story();
    const { cut } = await rowOf(started.cutRef);
    expect(() => planAdd(cut, undefined, new Date())).toThrow(/one picture/);
  });

  it("a tall picture sent without the shape is still a 4:5 grid post", async () => {
    const { started } = await done(1, { "slide-01.jpg": { bytes: tall() } });
    expect((await rowOf(started.cutRef)).cut.postFrame).toEqual({ width: 1080, height: 1350 });
  });
});
