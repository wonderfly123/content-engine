/**
 * The connector's asset upload (start_asset_upload, get_asset_upload_links, finish_asset_upload) against a real
 * (in-memory) Postgres, with R2 mocked: the website's rules and dedupe apply, the shell lines PUT each part, finish reads
 * the parts back and files the asset with tagging started, another brand's upload is refused, and a workspace whose
 * assets switch is read-only never reaches the tool.
 */
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";
import type { Access } from "@/lib/auth/access";
import type { McpDeps, ToolContext } from "../run-tool";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  Object.assign(process.env, { R2_ACCOUNT_ID: "acct", R2_ACCESS_KEY_ID: "id", R2_SECRET_ACCESS_KEY: "secret", R2_BUCKET: "bucket", APP_URL: "https://app.nekter.test" });
  return { user: null as unknown, heads: new Map<string, number>(), parts: [] as Array<{ partNumber: number; etag: string }>, describe: [] as string[], completed: 0 };
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => h.user }));
vi.mock("@/lib/limits/storage", () => ({
  storageRoom: async () => ({ usedBytes: 0, limitBytes: 1e15, full: false }),
  storageFullBody: () => ({ error: "storage_limit" }),
}));
vi.mock("@/lib/storage/r2", async () => {
  const actual = await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2");
  return {
    ...actual,
    createMultipartUpload: vi.fn(async () => "upload-1"),
    completeMultipartUpload: vi.fn(async () => void h.completed++),
    abortMultipartUpload: vi.fn(async () => undefined),
    listUploadedParts: vi.fn(async () => h.parts),
    deleteObject: vi.fn(async () => undefined),
    headObject: vi.fn(async (key: string) => (h.heads.has(key) ? { size: h.heads.get(key)!, contentType: null, etag: null } : null)),
    presignPut: (key: string) => `https://r2.test/put/${key}`,
    presignGet: (key: string) => `https://r2.test/get/${key}`,
    presignUploadPart: (key: string, _id: string, n: number) => `https://r2.test/part/${n}/${key}`,
  };
});
vi.mock("@/lib/media/describe", async () => {
  const actual = await vi.importActual<typeof import("@/lib/media/describe")>("@/lib/media/describe");
  return { ...actual, requestDescribe: vi.fn(async (id: string) => void h.describe.push(id)) };
});
vi.mock("@/lib/assets/camera-make", async () => ({
  ...(await vi.importActual<typeof import("@/lib/assets/camera-make")>("@/lib/assets/camera-make")),
  makeFromPhotoUrl: vi.fn(async () => null),
  makeFromVideo: vi.fn(async () => null),
}));
vi.mock("@/lib/credentials/store", () => ({ getCredential: async () => null, getCredentialState: async () => null }));

import { finishAssetUpload, getAssetUploadLinks, startAssetUpload } from "../tools/asset-upload";
import { runTool } from "../run-tool";
import { readUploadToken } from "@/lib/assets/library-upload";
import { partCommand, shellQuote } from "@/lib/assets/connector-upload";
import { rememberDeletedImportHashes } from "@/lib/assets/import-skip";
import { buildLibraryKey } from "@/lib/storage/keys";

let db: TestDb;
let a: Seeded;
let brandA: string;
let brandB: string;
const MD5 = "0123456789abcdef0123456789abcdef";
const MB = 1024 ** 2;

const ctx = (brandId: string, slug = brandId === brandA ? "up-a" : "up-b"): ToolContext => ({
  user: h.user as Access,
  workspaceId: a.workspaceId,
  role: "organization_admin",
  level: "write",
  brand: { id: brandId, slug, name: "Brand", workspaceId: a.workspaceId, role: "organization_admin" },
});
type Started = { upload_ref?: string; part_count?: number; part_size?: number; lines?: Array<{ part: number; command: string }>; next_part?: number; status?: string; asset?: { id: string; title: string }; error?: string };
const start = async (brandId: string, args: Record<string, unknown>) => (await startAssetUpload.handler({ filename: "IMG_0420.MOV", size_bytes: 3 * MB, md5: MD5, ...args }, ctx(brandId))) as Started;
const filedKey = (ref: string) => {
  const t = readUploadToken(ref)!;
  return buildLibraryKey({ workspaceId: t.w, assetId: t.a, filename: t.f });
};

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  h.user = a.user;
  [{ id: brandA }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "A", slug: "up-a", status: "active" }).returning();
  [{ id: brandB }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "B", slug: "up-b", status: "active" }).returning();
});

beforeEach(() => {
  h.heads.clear();
  h.parts = [];
  h.describe.length = 0;
  h.completed = 0;
});

describe("start_asset_upload", () => {
  it("opens the upload the website's way and returns one shell line per part, with the path quoted", async () => {
    const out = await start(brandA, { local_path: "/Users/me/Jordan's clips/IMG_0420.MOV" });
    expect(out).toMatchObject({ part_count: 1, part_size: 16 * MB });
    expect(readUploadToken(out.upload_ref)).toMatchObject({ b: brandA, w: a.workspaceId, k: "video", s: 3 * MB, m: MD5 });
    expect(out.lines).toHaveLength(1);
    expect(out.lines![0].command).toBe(`curl -sS -f -X PUT --upload-file '/Users/me/Jordan'\\''s clips/IMG_0420.MOV' 'https://r2.test/part/1/${filedKey(out.upload_ref!)}'`);
    expect(out.next_part).toBeUndefined();
  });

  it("splits a large file into dd | curl lines and hands out the rest in batches", async () => {
    const out = await start(brandA, { size_bytes: 600 * MB });
    expect(out.part_count).toBe(38);
    expect(out.lines).toHaveLength(25);
    expect(out.lines![2].command).toMatch(/^dd if='<path>' bs=16777216 skip=2 count=1 2>\/dev\/null \| curl -sS -f -X PUT -H 'Content-Type:' --data-binary @- 'https:\/\/r2\.test\/part\/3\//);
    expect(out.next_part).toBe(26);
    const more = (await getAssetUploadLinks.handler({ upload_ref: out.upload_ref, from_part: 26 }, ctx(brandA))) as { lines: Array<{ part: number }>; next_part?: number };
    expect(more.lines.map((l) => l.part)).toEqual(Array.from({ length: 13 }, (_, i) => 26 + i));
    expect(more.next_part).toBeUndefined();
  });

  it("applies the website's type and size rules", async () => {
    expect((await start(brandA, { filename: "notes.txt" })).error).toMatch(/not a type the library takes/);
    expect((await start(brandA, { size_bytes: 11 * 1024 ** 3 })).error).toMatch(/can be up to/);
  });

  it("does not open an upload for a file the library already has, unless asked", async () => {
    const [dup] = await db.insert(schema.assets).values({ brandId: brandA, kind: "video", label: "Already here", storageUrl: "r2://x", contentMd5: "ffffffffffffffffffffffffffffffff" }).returning();
    const out = await start(brandA, { md5: "ffffffffffffffffffffffffffffffff" });
    expect(out).toEqual({ status: "already_in_library", asset: { id: dup.id, title: "Already here" }, next: expect.any(String) });
    expect((await start(brandA, { md5: "ffffffffffffffffffffffffffffffff", upload_anyway: true })).upload_ref).toBeTruthy();
    // Another brand's copy is not this brand's.
    expect((await start(brandB, { md5: "ffffffffffffffffffffffffffffffff" })).upload_ref).toBeTruthy();
  });

  it("remembers what was deleted before, and brings it back only when asked", async () => {
    await rememberDeletedImportHashes(brandA, ["eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"]);
    expect((await start(brandA, { md5: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" })).status).toBe("deleted_before");
    expect((await start(brandA, { md5: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", bring_back: true })).upload_ref).toBeTruthy();
  });
});

describe("finish_asset_upload", () => {
  it("lists the parts that have not arrived", async () => {
    const out = await start(brandA, { size_bytes: 40 * MB });
    h.parts = [{ partNumber: 1, etag: '"e1"' }];
    const r = (await finishAssetUpload.handler({ upload_ref: out.upload_ref }, ctx(brandA))) as { error?: string; missingParts?: number[] };
    expect(r.error).toMatch(/2 of 3 parts/);
    expect(r.missingParts).toEqual([2, 3]);
    expect(h.completed).toBe(0);
  });

  it("without the frames container (and no ffmpeg) a video is filed but says no frames could be made, as a website upload would", async () => {
    const out = await start(brandA, {});
    h.parts = [{ partNumber: 1, etag: '"e1"' }];
    h.heads.set(filedKey(out.upload_ref!), 3 * MB);
    const r = (await finishAssetUpload.handler({ upload_ref: out.upload_ref }, ctx(brandA))) as { asset: { id: string; tagging: string } };
    expect(r.asset.tagging).toBe("failed");
    const [row] = await db.select().from(schema.assets).where(eq(schema.assets.id, r.asset.id));
    expect(row.describeError).toBe("No frames could be made for this video.");
  });

  it("reads the parts back, files the video under its event and hands it to the frames container; a second call answers the same", async () => {
    vi.stubEnv("CF_FRAMES_URL", "https://nekter-frames.example.workers.dev");
    vi.stubEnv("CF_FRAMES_SECRET", "cf");
    // A new file (the one above is in the library now, under the shared MD5).
    const out = await start(brandA, { size_bytes: 40 * MB, event_name: "Holiday Market", md5: "abcdefabcdefabcdefabcdefabcdefab" });
    h.parts = [1, 2, 3].map((n) => ({ partNumber: n, etag: `"e${n}"` }));
    h.heads.set(filedKey(out.upload_ref!), 40 * MB);
    const r = (await finishAssetUpload.handler({ upload_ref: out.upload_ref }, ctx(brandA))) as { asset: { id: string; kind: string; tagging: string } };
    vi.unstubAllEnvs();
    expect(r.asset).toMatchObject({ kind: "video", tagging: "pending" });
    expect(h.completed).toBe(1);
    const [row] = await db.select().from(schema.assets).where(eq(schema.assets.id, r.asset.id));
    expect(row).toMatchObject({ brandId: brandA, contentMd5: "abcdefabcdefabcdefabcdefabcdefab", label: "Holiday Market", describeStatus: "pending", source: "uploaded" });
    await vi.waitFor(() => expect(h.describe).toContain(r.asset.id));
    const again = (await finishAssetUpload.handler({ upload_ref: out.upload_ref }, ctx(brandA))) as { asset: { id: string } };
    expect(again.asset.id).toBe(r.asset.id);
    expect(h.completed).toBe(1);
  });
});

describe("brand separation and the workspace switch", () => {
  it("refuses another brand's upload_ref, for links and for finish", async () => {
    const out = await start(brandA, {});
    expect(((await getAssetUploadLinks.handler({ upload_ref: out.upload_ref, from_part: 1 }, ctx(brandB))) as { error?: string }).error).toMatch(/not open/);
    expect(((await finishAssetUpload.handler({ upload_ref: out.upload_ref }, ctx(brandB))) as { error?: string }).error).toMatch(/not open/);
    expect(h.completed).toBe(0);
  });

  it("a workspace whose assets switch is read-only (or off) never reaches the upload tools", async () => {
    const handler = vi.fn(async () => ({ ok: true }));
    for (const level of ["read", "off"] as const) {
      const deps: McpDeps = {
        requireUser: async () => h.user as Access,
        requireWorkspace: async () => ({ workspaceId: a.workspaceId, role: "organization_admin" }),
        requireBrand: async () => ({ id: brandA, slug: "up-a", name: "A", workspaceId: a.workspaceId, role: "organization_admin" }),
        getMcpAccess: async () => ({ assets: level }) as never,
      };
      for (const tool of [startAssetUpload, getAssetUploadLinks, finishAssetUpload]) {
        const res = await runTool({ name: tool.name, feature: tool.feature, mode: tool.mode, brandScoped: tool.brandScoped }, { brand: "up-a" }, handler, deps);
        expect(res.isError).toBe(true);
        expect(res.content[0].text).toMatch(/Write access to Assets is turned off/);
      }
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("the tools are writing, brand-scoped asset tools", () => {
    for (const tool of [startAssetUpload, getAssetUploadLinks, finishAssetUpload]) {
      expect({ feature: tool.feature, mode: tool.mode, brandScoped: tool.brandScoped }).toEqual({ feature: "assets", mode: "write", brandScoped: true });
      expect(tool.input).toHaveProperty("brand");
      expect(tool.description.length).toBeLessThan(420);
    }
  });
});

describe("shell lines", () => {
  it("quote any path and cut whole parts", () => {
    expect(shellQuote("a'b c")).toBe(`'a'\\''b c'`);
    expect(partCommand("/f.mov", "https://u", 1, 10, 1)).toBe("curl -sS -f -X PUT --upload-file '/f.mov' 'https://u'");
    expect(partCommand("/f.mov", "https://u", 3, 10, 4)).toContain("bs=10 skip=2 count=1");
  });
});
