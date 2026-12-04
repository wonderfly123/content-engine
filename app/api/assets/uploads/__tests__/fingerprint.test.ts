/**
 * Content fingerprints (MD5) in the library upload routes: start and complete store a valid one and refuse a malformed one,
 * the check route says what is in the brand's library or was deleted before (never another brand's assets), and a file that
 * lands is no longer "deleted, do not bring back". Same mocks as route.test.ts (in-memory Postgres; R2 and Claude mocked).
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
import { POST as check } from "../check/route";
import { POST as complete } from "../[mediaId]/complete/route";
import { readDeletedImportHashes, rememberDeletedImportHashes } from "@/lib/assets/import-skip";
import { readUploadToken } from "@/lib/assets/library-upload";

let db: TestDb;
let a: Seeded;
let b: Seeded;

const M = (c: string) => c.repeat(32);
const post = (url: string, body?: unknown) => {
  const r = new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  Object.defineProperty(r, "nextUrl", { value: new URL(url), configurable: true });
  return r as never;
};
const open = async (body: Record<string, unknown>) => {
  const res = await start(post("http://localhost/api/assets/uploads", { brandId: h.own.brandId, filename: "a.jpg", size: 10, ...body }));
  return { res, json: (await res.clone().json()) as Record<string, any> };
};
const finish = (mediaId: string, body: Record<string, unknown> = {}) =>
  complete(post(`http://localhost/api/assets/uploads/${mediaId}/complete`, { parts: [{ partNumber: 1, etag: '"e"' }], ...body }), { params: Promise.resolve({ mediaId }) });
const ask = async (md5s: unknown, brandId = h.own.brandId) => {
  const res = await check(post("http://localhost/api/assets/uploads/check", { brandId, md5s }));
  return { res, json: (await res.clone().json()) as { found?: Array<{ md5: string; assetId: string; title: string }>; deleted?: string[] } };
};
const landed = (mediaId: string) => {
  const t = readUploadToken(mediaId)!;
  const key = `ws/${t.w}/library/${t.a}-${t.f}`;
  h.heads.set(key, t.s).set(`ws/${t.w}/frames/${t.a}-thumb.jpg`, 1).set(`ws/${t.w}/frames/${t.a}-sheet.jpg`, 1);
  return t;
};
const assetOf = async (id: string) => (await db.select().from(schema.assets).where(eq(schema.assets.id, id)))[0];

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  if (!a) {
    a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
    b = await seedWorkspace(db, "Bravo", "00000000-0000-4000-8000-00000000000b");
  }
  h.own = { brandId: a.brandId, workspaceId: a.workspaceId };
  h.heads.clear();
  h.deleted.length = 0;
  h.describe.length = 0;
  h.storageFull = false;
  h.make = null;
  await db.update(schema.assets).set({ contentMd5: null, archived: false });
  await db.update(schema.brands).set({ settingsJson: {} });
});

describe("start and complete store the browser's fingerprint", () => {
  it("keeps a valid MD5 from start on the asset, and only as a hint", async () => {
    const { res, json } = await open({ md5: M("a") });
    expect(res.status).toBe(200);
    expect(readUploadToken(json.mediaId)).toMatchObject({ m: M("a") });
    landed(json.mediaId);
    expect((await finish(json.mediaId)).status).toBe(201);
    expect((await assetOf(readUploadToken(json.mediaId)!.a)).contentMd5).toBe(M("a"));
  });

  it("takes the MD5 that complete sends for big files, over none at start", async () => {
    const { json } = await open({});
    landed(json.mediaId);
    expect((await finish(json.mediaId, { md5: M("b") })).status).toBe(201);
    expect((await assetOf(readUploadToken(json.mediaId)!.a)).contentMd5).toBe(M("b"));
  });

  it("files a file with no fingerprint (null)", async () => {
    const { json } = await open({});
    landed(json.mediaId);
    await finish(json.mediaId);
    expect((await assetOf(readUploadToken(json.mediaId)!.a)).contentMd5).toBeNull();
  });

  it("refuses a malformed MD5 at start and at complete", async () => {
    for (const bad of ["abc", "G".repeat(32), M("a").toUpperCase(), M("a") + "0", 12]) expect((await open({ md5: bad })).res.status).toBe(400);
    const { json } = await open({});
    landed(json.mediaId);
    expect((await finish(json.mediaId, { md5: "nope" })).status).toBe(400);
    expect(await assetOf(readUploadToken(json.mediaId)!.a)).toBeUndefined();
  });

  it("tells start's caller when the library has the file or it was deleted before, and still opens the upload", async () => {
    await db.update(schema.assets).set({ contentMd5: M("c") }).where(eq(schema.assets.id, a.assetId));
    const inLib = await open({ md5: M("c") });
    expect(inLib.res.status).toBe(200);
    expect(inLib.json.inLibrary).toMatchObject({ assetId: a.assetId });
    await rememberDeletedImportHashes(a.brandId, [M("d")]);
    expect((await open({ md5: M("d") })).json.deletedBefore).toBe(true);
    const fresh = await open({ md5: M("e") });
    expect(fresh.json.inLibrary).toBeUndefined();
    expect(fresh.json.deletedBefore).toBeUndefined();
  });

  it("uploading anyway takes the fingerprint off the deleted list; an unrelated one stays", async () => {
    await rememberDeletedImportHashes(a.brandId, [M("d"), M("f")]);
    const { json } = await open({ md5: M("d") });
    landed(json.mediaId);
    await finish(json.mediaId);
    await vi.waitFor(async () => expect(await readDeletedImportHashes(a.brandId)).toEqual([M("f")]));
  });
});

describe("POST /api/assets/uploads/check", () => {
  it("reports what is in the library (with the asset's id and title) and what was deleted before", async () => {
    await db.update(schema.assets).set({ contentMd5: M("1"), label: "Beach day" }).where(eq(schema.assets.id, a.assetId));
    await rememberDeletedImportHashes(a.brandId, [M("2")]);
    const { res, json } = await ask([M("1"), M("2"), M("3")]);
    expect(res.status).toBe(200);
    expect(json.found).toEqual([{ md5: M("1"), assetId: a.assetId, title: "Beach day" }]);
    expect(json.deleted).toEqual([M("2")]);
  });

  it("reports nothing for a fingerprint nobody has", async () => {
    expect((await ask([M("9")])).json).toEqual({ found: [], deleted: [] });
  });

  it("never reports another brand's asset, nor its deleted list", async () => {
    await db.update(schema.assets).set({ contentMd5: M("4") }).where(eq(schema.assets.id, b.assetId));
    await rememberDeletedImportHashes(b.brandId, [M("5")]);
    expect((await ask([M("4"), M("5")])).json).toEqual({ found: [], deleted: [] });
  });

  it("ignores an archived asset (it is not in the library the person sees)", async () => {
    await db.update(schema.assets).set({ contentMd5: M("6"), archived: true }).where(eq(schema.assets.id, a.assetId));
    expect((await ask([M("6")])).json.found).toEqual([]);
  });

  it("answers 404 for a brand outside the caller's workspace, and 400 for a bad list", async () => {
    await expect(ask([M("1")], b.brandId)).rejects.toMatchObject({ status: 404 });
    expect((await ask([])).res.status).toBe(400);
    expect((await ask(["nope"])).res.status).toBe(400);
    expect((await ask(Array.from({ length: 201 }, (_, i) => i.toString(16).padStart(32, "0")))).res.status).toBe(400);
  });
});
