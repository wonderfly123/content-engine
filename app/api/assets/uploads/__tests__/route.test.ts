/**
 * The library upload routes against a real (in-memory) Postgres with R2, the frames worker and Claude mocked. Who may
 * call them is proved by the separation test; this covers the flow, the limits and what gets filed and tagged.
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  // Dummy storage settings, so the asset links in the answer can be signed (nothing is sent anywhere).
  Object.assign(process.env, { R2_ACCOUNT_ID: "acct", R2_ACCESS_KEY_ID: "id", R2_SECRET_ACCESS_KEY: "secret", R2_BUCKET: "bucket" });
  return {
    own: { brandId: "", workspaceId: "" },
    heads: new Map<string, number>(),
    deleted: [] as string[],
    storageFull: false,
    describe: [] as string[],
    make: null as string | null,
  };
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/workspace", () => {
  class AccessError extends Error {
    constructor(public readonly status: number, message: string) {
      super(message);
    }
  }
  return {
    AccessError,
    guard: <A extends unknown[]>(handler: (...args: A) => unknown) => handler,
    requireBrand: async (brandId: string) => {
      if (brandId !== h.own.brandId) throw new AccessError(404, "Not found.");
      return { brandId, workspaceId: h.own.workspaceId };
    },
  };
});
vi.mock("@/lib/limits/storage", () => ({
  storageRoom: async () => ({ usedBytes: h.storageFull ? 10 : 0, limitBytes: h.storageFull ? 11 : 1e15, full: false }),
  storageFullBody: () => ({ error: "storage_limit" }),
}));
vi.mock("@/lib/storage/r2", async () => {
  const actual = await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2");
  return {
    ...actual,
    createMultipartUpload: vi.fn(async () => "upload-1"),
    completeMultipartUpload: vi.fn(async () => undefined),
    abortMultipartUpload: vi.fn(async () => undefined),
    deleteObject: vi.fn(async (key: string) => void h.deleted.push(key)),
    headObject: vi.fn(async (key: string) => (h.heads.has(key) ? { size: h.heads.get(key)!, contentType: null, etag: null } : null)),
    presignPut: (key: string) => `https://r2.test/put/${key}`,
    presignGet: (key: string) => `https://r2.test/get/${key}`,
    presignUploadPart: (key: string, id: string, n: number) => `https://r2.test/part/${n}/${key}`,
  };
});
vi.mock("@/lib/media/describe", async () => {
  const actual = await vi.importActual<typeof import("@/lib/media/describe")>("@/lib/media/describe");
  return { ...actual, requestDescribe: vi.fn(async (id: string) => void h.describe.push(id)) };
});
vi.mock("@/lib/assets/camera-make", async () => ({
  ...(await vi.importActual<typeof import("@/lib/assets/camera-make")>("@/lib/assets/camera-make")),
  makeFromPhotoUrl: vi.fn(async () => h.make),
  makeFromVideo: vi.fn(async () => h.make),
}));
vi.mock("@/lib/credentials/store", () => ({ getCredential: async () => null, getCredentialState: async () => null }));
vi.mock("@/lib/assets/pictures", async () => {
  const actual = await vi.importActual<typeof import("@/lib/assets/pictures")>("@/lib/assets/pictures");
  return {
    ...actual,
    makeStillPictures: vi.fn(async (_original: Buffer, _file: { name?: string | null; mime?: string | null }): Promise<{ thumb: Buffer; view: Buffer; width: number; height: number }> => {
      throw new Error("sharp cannot read it");
    }),
    readOriginal: vi.fn(async () => Buffer.from("x")),
    writePicture: vi.fn(async () => true),
  };
});

import { POST as start } from "../route";
import { POST as parts } from "../[mediaId]/parts/route";
import { POST as complete } from "../[mediaId]/complete/route";
import { POST as abort } from "../[mediaId]/abort/route";
import { readUploadToken, signUploadToken, taggingState } from "@/lib/assets/library-upload";
import { makeStillPictures } from "@/lib/assets/pictures";
import { frameKey } from "@/lib/media/describe";

let db: TestDb;
let a: Seeded;

const req = (url: string, body?: unknown) => {
  const r = new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  Object.defineProperty(r, "nextUrl", { value: new URL(url), configurable: true });
  return r as never;
};
const open = async (body: Record<string, unknown>) => {
  const res = await start(req("http://localhost/api/assets/uploads", { brandId: h.own.brandId, ...body }));
  return { res, json: (await res.clone().json()) as Record<string, any> };
};
const finish = async (mediaId: string, body: Record<string, unknown> = {}, count = 1) =>
  complete(req(`http://localhost/api/assets/uploads/${mediaId}/complete`, { parts: Array.from({ length: count }, (_, i) => ({ partNumber: i + 1, etag: `"e${i}"` })), ...body }), { params: Promise.resolve({ mediaId }) });
const assetOf = async (token: string) => (await db.select().from(schema.assets).where(eq(schema.assets.id, readUploadToken(token)!.a)))[0];
const keyOf = (t: ReturnType<typeof readUploadToken>, which: "orig" | "thumb" | "sheet" = "orig") =>
  which === "orig" ? `ws/${t!.w}/library/${t!.a}-${t!.f.replace(/[^A-Za-z0-9._-]/g, "-")}` : frameKey(t!.w, t!.a, which);

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  if (!a) a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  h.own = { brandId: a.brandId, workspaceId: a.workspaceId };
  h.heads.clear();
  h.deleted.length = 0;
  h.describe.length = 0;
  h.storageFull = false;
  h.make = null;
});

describe("the signed upload token", () => {
  const payload = { a: "11111111-1111-4111-8111-111111111111", b: "b", w: "w", u: "u", k: "image" as const, f: "a.jpg", c: "image/jpeg", s: 10, e: null, x: Date.now() + 60_000 };
  it("round-trips and refuses a forged, edited, expired or malformed token", () => {
    const t = signUploadToken(payload);
    expect(readUploadToken(t)).toEqual(payload);
    const [body, sig] = t.split(".");
    expect(readUploadToken(`${body}.${sig.slice(0, -2)}xx`)).toBeNull();
    expect(readUploadToken(`${Buffer.from(JSON.stringify({ ...payload, b: "victim" })).toString("base64url")}.${sig}`)).toBeNull();
    expect(readUploadToken(signUploadToken({ ...payload, x: Date.now() - 1 }))).toBeNull();
    for (const bad of ["", "x", "a.b.c", null, 5, "x".repeat(5000)]) expect(readUploadToken(bad)).toBeNull();
  });
  it("maps tagging status for the client", () => {
    expect([taggingState("pending"), taggingState("done"), taggingState("failed"), taggingState(null)]).toEqual(["pending", "done", "failed", "none"]);
  });
});

describe("POST /api/assets/uploads (start)", () => {
  it("opens an upload for a photo: parts, a signed id, and links for its thumbnail and tagging picture", async () => {
    const { res, json } = await open({ filename: "IMG 0001.JPG", size: 30 * 1024 ** 2 });
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ partSize: 16 * 1024 ** 2, partCount: 2 });
    const t = readUploadToken(json.mediaId)!;
    expect(t).toMatchObject({ b: a.brandId, w: a.workspaceId, u: "upload-1", k: "image", s: 30 * 1024 ** 2, e: null });
    expect(json.pictures.thumbUrl).toContain(keyOf(t, "thumb"));
    expect(json.pictures.sheetUrl).toContain(keyOf(t, "sheet"));
  });

  it("a logo gets a thumbnail link only, a video both (the browser makes its contact sheet), and the chosen event travels in the token", async () => {
    const logo = await open({ filename: "mark.svg", size: 1000, kind: "logo", eventName: "Brand Kit" });
    expect(Object.keys(logo.json.pictures)).toEqual(["thumbUrl"]);
    expect(readUploadToken(logo.json.mediaId)).toMatchObject({ k: "logo", e: "Brand Kit" });
    const video = await open({ filename: "clip.mov", size: 3 * 1024 ** 3 });
    expect(Object.keys(video.json.pictures)).toEqual(["thumbUrl", "sheetUrl"]);
    expect(video.json.partCount).toBe(Math.ceil((3 * 1024 ** 3) / (16 * 1024 ** 2)));
  });

  it("takes camera originals and big videos, and refuses beyond the limits", async () => {
    expect((await open({ filename: "raw.jpg", size: 200 * 1024 ** 2 })).res.status).toBe(200);
    expect((await open({ filename: "huge.png", size: 501 * 1024 ** 2 })).res.status).toBe(413);
    expect((await open({ filename: "big.mov", size: 10 * 1024 ** 3 })).res.status).toBe(200);
    expect((await open({ filename: "bigger.mov", size: 10 * 1024 ** 3 + 1 })).res.status).toBe(413);
  });

  it("refuses unsupported types, a kind that does not fit the file, bad bodies and another brand's library", async () => {
    expect((await open({ filename: "notes.pdf", size: 10 })).res.status).toBe(415);
    expect((await open({ filename: "clip.mov", size: 10, kind: "logo" })).res.status).toBe(415);
    expect((await open({ filename: "", size: 10 })).res.status).toBe(400);
    expect((await open({ filename: "a.jpg", size: 0 })).res.status).toBe(400);
    await expect(open({ filename: "a.jpg", size: 10, brandId: "22222222-2222-4222-8222-222222222222" })).rejects.toMatchObject({ status: 404 });
  });

  it("refuses a file that does not fit the workspace's storage", async () => {
    h.storageFull = true;
    const { res, json } = await open({ filename: "a.jpg", size: 5 });
    expect(res.status).toBe(413);
    expect(json.message).toMatch(/storage left/);
  });
});

describe("parts and abort", () => {
  it("hands out part links, refuses parts the file does not have and a forged id", async () => {
    const { json } = await open({ filename: "a.jpg", size: 20 * 1024 ** 2 });
    const ask = (mediaId: string, partNumbers: number[]) => parts(req(`http://x/${mediaId}`, { partNumbers }), { params: Promise.resolve({ mediaId }) });
    const ok = await ask(json.mediaId, [1, 2]);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { urls: Array<{ partNumber: number }> }).urls.map((u) => u.partNumber)).toEqual([1, 2]);
    expect((await ask(json.mediaId, [3])).status).toBe(400);
    await expect(ask(`${json.mediaId}x`, [1])).rejects.toMatchObject({ status: 404 }); // a forged id names no brand
  });

  it("abort cancels an unfinished upload and removes its pictures", async () => {
    const { json } = await open({ filename: "a.jpg", size: 10 });
    const res = await abort(req("http://x"), { params: Promise.resolve({ mediaId: json.mediaId }) });
    expect(res.status).toBe(200);
    expect(h.deleted).toEqual([keyOf(readUploadToken(json.mediaId), "thumb"), keyOf(readUploadToken(json.mediaId), "sheet")]);
  });
});

describe("POST /api/assets/uploads/[mediaId]/complete", () => {
  it("files a photo in R2 with its facts, event and picture, and starts tagging without waiting for it", async () => {
    const { json } = await open({ filename: "IMG_0001.JPG", size: 1000, eventName: "Bloomingdale's - Activation" });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 1000).set(keyOf(t, "thumb"), 5).set(keyOf(t, "sheet"), 9);
    const res = await finish(json.mediaId, { width: 4000, height: 6000, durationSec: undefined });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { asset: Record<string, unknown>; tagging: string };
    expect(body.tagging).toBe("pending");
    const row = await assetOf(json.mediaId);
    expect(row).toMatchObject({
      brandId: a.brandId, kind: "image", source: "uploaded", mimeType: "image/jpeg", sizeBytes: 1000, width: 4000, height: 6000, orientation: "vertical",
      storageUrl: `r2://${keyOf(t)}`, thumbnailUrl: `r2://${keyOf(t, "thumb")}`, describeStatus: "pending", describeError: null, section: "events",
      label: "Bloomingdale's - Activation", sourcePath: `app-upload/${t.a}/IMG_0001.JPG`,
    });
    const [event] = await db.select().from(schema.assetEvents).where(eq(schema.assetEvents.id, row.eventId!));
    expect(event.name).toBe("Bloomingdale's - Activation");
    expect(row.tags).toEqual(["Bloomingdale's - Activation"]); // never words from the file name
    expect(body.asset).toMatchObject({ eventName: "Bloomingdale's - Activation", orientation: "vertical" });
    await vi.waitFor(() => expect(h.describe).toEqual([t.a]));
  });

  it("fills Shot on from the file's own camera maker when the person left it Not set, never over their choice", async () => {
    h.make = "Apple";
    const left = await open({ filename: "IMG_1.HEIC", size: 10 });
    const t1 = readUploadToken(left.json.mediaId)!;
    h.heads.set(keyOf(t1), 10).set(keyOf(t1, "thumb"), 1).set(keyOf(t1, "sheet"), 1);
    expect((await finish(left.json.mediaId)).status).toBe(201);
    await vi.waitFor(async () => expect((await assetOf(left.json.mediaId)).captureSource).toBe("iphone"));

    const chosen = await open({ filename: "IMG_2.JPG", size: 10, source: "pro_camera" });
    const t2 = readUploadToken(chosen.json.mediaId)!;
    h.heads.set(keyOf(t2), 10).set(keyOf(t2, "thumb"), 1).set(keyOf(t2, "sheet"), 1);
    expect((await finish(chosen.json.mediaId)).status).toBe(201);
    await new Promise((r) => setTimeout(r, 50));
    expect((await assetOf(chosen.json.mediaId)).captureSource).toBe("pro_camera");

    h.make = "Mystery Co";
    const other = await open({ filename: "IMG_3.JPG", size: 10 });
    const t3 = readUploadToken(other.json.mediaId)!;
    h.heads.set(keyOf(t3), 10).set(keyOf(t3, "thumb"), 1).set(keyOf(t3, "sheet"), 1);
    expect((await finish(other.json.mediaId)).status).toBe(201);
    await new Promise((r) => setTimeout(r, 50));
    expect((await assetOf(other.json.mediaId)).captureSource).toBeNull();
  });

  it("is idempotent: a retried complete returns the asset and does not tag it twice", async () => {
    const { json } = await open({ filename: "a.jpg", size: 10 });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 10).set(keyOf(t, "thumb"), 1).set(keyOf(t, "sheet"), 1);
    expect((await finish(json.mediaId)).status).toBe(201);
    const again = await finish(json.mediaId);
    expect(again.status).toBe(200);
    expect(((await again.json()) as { asset: { id: string } }).asset.id).toBe(t.a);
    await vi.waitFor(() => expect(h.describe).toHaveLength(1));
  });

  it("refuses an upload that did not arrive complete, and removes it", async () => {
    const { json } = await open({ filename: "a.jpg", size: 10 });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 9);
    const res = await finish(json.mediaId);
    expect(res.status).toBe(422);
    expect(h.deleted).toEqual([keyOf(t)]);
    expect(await assetOf(json.mediaId)).toBeUndefined();
  });

  it("refuses missing parts and a forged id", async () => {
    const { json } = await open({ filename: "a.jpg", size: 20 * 1024 ** 2 });
    expect((await finish(json.mediaId, {}, 1)).status).toBe(400);
    await expect(finish(`${json.mediaId}x`)).rejects.toMatchObject({ status: 404 });
  });

  it("a HEIC the browser could not decode is converted on the server: thumbnail and tagging picture made, tagging started", async () => {
    vi.mocked(makeStillPictures).mockClear();
    vi.mocked(makeStillPictures).mockResolvedValueOnce({ thumb: Buffer.from("t"), view: Buffer.from("v"), width: 3024, height: 4032 });
    const { json } = await open({ filename: "IMG_9.HEIC", size: 50 });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 50); // the browser put no thumbnail and no tagging picture
    const res = await finish(json.mediaId);
    expect(res.status).toBe(201);
    expect(makeStillPictures).toHaveBeenCalledTimes(1);
    expect(vi.mocked(makeStillPictures).mock.calls[0][1]).toEqual({ name: "IMG_9.HEIC", mime: "image/heic" });
    expect(await assetOf(json.mediaId)).toMatchObject({ kind: "image", mimeType: "image/heic", thumbnailUrl: `r2://${keyOf(t, "thumb")}`, width: 3024, height: 4032, orientation: "vertical", describeStatus: "pending", describeError: null, storageUrl: `r2://${keyOf(t)}` });
    await vi.waitFor(() => expect(h.describe).toEqual([t.a]));
  });

  it("a HEIC the server cannot convert is filed untagged with the reason, never failing the upload", async () => {
    vi.mocked(makeStillPictures).mockRejectedValueOnce(new Error("This HEIC photo could not be converted for tagging."));
    const { json } = await open({ filename: "IMG_9.HEIC", size: 50 });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 50);
    const res = await finish(json.mediaId);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { tagging: string }).tagging).toBe("failed");
    expect(await assetOf(json.mediaId)).toMatchObject({ kind: "image", mimeType: "image/heic", thumbnailUrl: null, describeStatus: "failed", describeError: expect.stringContaining("HEIC") });
    expect(h.describe).toEqual([]);
  });

  it("a HEIC the browser did convert (Safari) is tagged like any photo", async () => {
    const { json } = await open({ filename: "IMG_9.HEIC", size: 50 });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 50).set(keyOf(t, "thumb"), 1).set(keyOf(t, "sheet"), 1);
    await finish(json.mediaId, { width: 3024, height: 4032 });
    expect(await assetOf(json.mediaId)).toMatchObject({ describeStatus: "pending", orientation: "vertical" });
    await vi.waitFor(() => expect(h.describe).toEqual([t.a]));
  });

  it("a video whose contact sheet the browser put in R2 is filed with its facts and tagged straight away, no Modal", async () => {
    const { json } = await open({ filename: "clip.MOV", size: 2000 });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 2000).set(keyOf(t, "thumb"), 4).set(keyOf(t, "sheet"), 9);
    const res = await finish(json.mediaId, { width: 1920, height: 1080, durationSec: 26.4 });
    expect(res.status).toBe(201);
    expect(await assetOf(json.mediaId)).toMatchObject({ kind: "video", mimeType: "video/quicktime", width: 1920, height: 1080, orientation: "horizontal", durationSec: 26, describeStatus: "pending", thumbnailUrl: `r2://${keyOf(t, "thumb")}` });
    await vi.waitFor(() => expect(h.describe).toEqual([t.a]));
  });

  it("a video the browser could not read (no sheet) and no ffmpeg here is filed untagged with 'No frames could be made'", async () => {
    const { json } = await open({ filename: "prores.mov", size: 2000 });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 2000);
    const res = await finish(json.mediaId);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { tagging: string }).tagging).toBe("failed");
    expect(await assetOf(json.mediaId)).toMatchObject({ kind: "video", describeStatus: "failed", describeError: "No frames could be made for this video.", thumbnailUrl: null });
    await new Promise((r) => setTimeout(r, 20));
    expect(h.describe).toEqual([]);
  });

  it("with the frames container set up, a video without a browser sheet is filed pending and handed to it", async () => {
    vi.stubEnv("CF_FRAMES_URL", "https://nekter-frames.example.workers.dev");
    vi.stubEnv("CF_FRAMES_SECRET", "cf");
    vi.stubEnv("APP_URL", "https://app.nekter.test");
    try {
      const { json } = await open({ filename: "prores.mov", size: 2000 });
      const t = readUploadToken(json.mediaId)!;
      h.heads.set(keyOf(t), 2000);
      const res = await finish(json.mediaId);
      expect(res.status).toBe(201);
      expect(((await res.json()) as { tagging: string }).tagging).toBe("pending");
      expect(await assetOf(json.mediaId)).toMatchObject({ kind: "video", describeStatus: "pending", describeError: null });
      await vi.waitFor(() => expect(h.describe).toEqual([t.a]));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("TAGGING_BROWSER_SHEET=0 with the container set up: the browser gets a thumbnail link only for a video, photos unchanged", async () => {
    vi.stubEnv("CF_FRAMES_URL", "https://nekter-frames.example.workers.dev");
    vi.stubEnv("CF_FRAMES_SECRET", "cf");
    vi.stubEnv("TAGGING_BROWSER_SHEET", "0");
    try {
      expect(Object.keys((await open({ filename: "clip.mov", size: 2000 })).json.pictures)).toEqual(["thumbUrl"]);
      expect(Object.keys((await open({ filename: "IMG_1.JPG", size: 2000 })).json.pictures)).toEqual(["thumbUrl", "sheetUrl"]);
      vi.stubEnv("CF_FRAMES_SECRET", "");
      expect(Object.keys((await open({ filename: "clip.mov", size: 2000 })).json.pictures)).toEqual(["thumbUrl", "sheetUrl"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a video uploaded as Finished video is tagged like any other video, and stays in finished_edits with the batch tags", async () => {
    const vocab = (await import("@/lib/assets/tag-vocabulary")).DEFAULT_VOCABULARY.terms[0];
    const { json } = await open({ filename: "final-cut.mp4", size: 2000, finished: true, eventName: "Holiday Market", tags: [vocab] });
    const t = readUploadToken(json.mediaId)!;
    expect(t.fin).toBe(true);
    h.heads.set(keyOf(t), 2000).set(keyOf(t, "thumb"), 4).set(keyOf(t, "sheet"), 9);
    const res = await finish(json.mediaId, { width: 1080, height: 1920, durationSec: 45 });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { tagging: string }).tagging).toBe("pending");
    const row = await assetOf(json.mediaId);
    expect(row).toMatchObject({ kind: "video", section: "finished_edits", describeStatus: "pending", label: "Holiday Market" });
    expect(row.tags).toEqual(expect.arrayContaining(["Holiday Market", vocab]));
    await vi.waitFor(() => expect(h.describe).toEqual([t.a]));
  });

  it("a finished video with no frames made is failed ('Needs review'), not silently skipped", async () => {
    const { json } = await open({ filename: "final-cut.mov", size: 2000, finished: true });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 2000);
    await finish(json.mediaId);
    expect(await assetOf(json.mediaId)).toMatchObject({ section: "finished_edits", describeStatus: "failed", describeError: "No frames could be made for this video." });
  });

  it("a logo is filed in the brand kit, never tagged or scored", async () => {
    const { json } = await open({ filename: "windandsea_logo-white.png", size: 300, kind: "logo" });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 300).set(keyOf(t, "thumb"), 1);
    const res = await finish(json.mediaId, { width: 800, height: 800 });
    expect(((await res.json()) as { tagging: string }).tagging).toBe("none");
    expect(await assetOf(json.mediaId)).toMatchObject({ kind: "logo", section: "brand_kit", orientation: "square", label: "windandsea logo white", describeStatus: null, usabilityStatus: null });
    await new Promise((r) => setTimeout(r, 20));
    expect(h.describe).toEqual([]);
  });

  it("puts a second file of the batch under the same event, case aside", async () => {
    const one = await open({ filename: "a.jpg", size: 10, eventName: "Hydration Pop-Up" });
    const two = await open({ filename: "b.jpg", size: 10, eventName: "hydration pop-up" });
    for (const j of [one, two]) {
      const t = readUploadToken(j.json.mediaId)!;
      h.heads.set(keyOf(t), 10).set(keyOf(t, "thumb"), 1).set(keyOf(t, "sheet"), 1);
      await finish(j.json.mediaId);
    }
    expect((await assetOf(one.json.mediaId)).eventId).toBe((await assetOf(two.json.mediaId)).eventId);
  });

  it("an upload with no event files with the name from the file and no tags", async () => {
    const { json } = await open({ filename: "cart_setup.jpg", size: 10 });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 10).set(keyOf(t, "thumb"), 1).set(keyOf(t, "sheet"), 1);
    await finish(json.mediaId);
    expect(await assetOf(json.mediaId)).toMatchObject({ eventId: null, label: "cart setup", tags: [] });
  });
});

describe("the batch form: event facts, source and tags", () => {
  const land = async (body: Record<string, unknown>) => {
    const { json } = await open({ size: 10, ...body });
    const t = readUploadToken(json.mediaId)!;
    h.heads.set(keyOf(t), 10).set(keyOf(t, "thumb"), 1).set(keyOf(t, "sheet"), 1);
    await finish(json.mediaId);
    return { token: json.mediaId as string, row: await assetOf(json.mediaId) };
  };
  const eventOf = async (id: string | null) => (await db.select().from(schema.assetEvents).where(eq(schema.assetEvents.id, id!)))[0];

  it("a NEW event gets the person's client, type and date, marked as human-edited so the AI never overwrites them", async () => {
    const { row } = await land({ filename: "a.jpg", eventName: "Batch Form Event", eventFacts: { client: "Tarte", eventType: "brand_activation", eventDate: "2026-02-28" } });
    const e = await eventOf(row.eventId);
    expect(e).toMatchObject({ client: "Tarte", eventType: "brand_activation", eventDate: "2026-02-28", month: "2026-02" });
    expect(new Set(e.editedFields)).toEqual(new Set(["client", "eventType", "eventDate", "month"]));
  });

  it("an event that already exists is not changed by the upload (its facts are edited through its own PATCH)", async () => {
    await land({ filename: "a.jpg", eventName: "Existing Event" });
    const { row } = await land({ filename: "b.jpg", eventName: "existing event", eventFacts: { client: "Someone Else" } });
    expect((await eventOf(row.eventId)).client).toBeNull();
  });

  it("the source applies to the file, and batch tags are kept as the person's own tags after the event, only from the brand's list", async () => {
    const { row } = await land({ filename: "c.jpg", eventName: "Tagged Batch", source: "pro_camera", tags: ["booth", "Crowd", "not on the list", "booth"] });
    expect(row).toMatchObject({ captureSource: "pro_camera" });
    expect(row.tags).toEqual(["Tagged Batch", "booth", "crowd"]);
  });

  it("refuses an unknown source, a bad date and too many tags", async () => {
    expect((await open({ filename: "a.jpg", size: 10, source: "dslr" })).res.status).toBe(400);
    expect((await open({ filename: "a.jpg", size: 10, eventName: "X", eventFacts: { eventDate: "Feb 3" } })).res.status).toBe(400);
    expect((await open({ filename: "a.jpg", size: 10, tags: Array.from({ length: 21 }, (_, i) => `t${i}`) })).res.status).toBe(400);
  });

  it("without a batch form the upload behaves as before: no source, no extra tags", async () => {
    const { row } = await land({ filename: "d.jpg" });
    expect(row).toMatchObject({ captureSource: null, tags: [] });
  });
});
