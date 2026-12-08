/**
 * finish_cut_upload with the cut's shot list by library asset id (lib/reels/upload-clips.ts): only videos of the
 * same brand, in range, adding up to the video; a re-upload without clips clears the list; list_cuts gives the list
 * and asset-based clip notes back; web copies are asked for once. In-memory database; R2 and the render container
 * are mocked.
 */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedRestrictedStaff, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.APP_URL = "https://app.nekter.test";
  process.env.CF_RENDER_URL = "https://render.test";
  process.env.CF_RENDER_SECRET = "render-secret";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
const r2 = vi.hoisted(() => ({
  presignPut: vi.fn((key: string, expires?: number) => `https://r2.test/put/${key}?exp=${expires}`),
  presignGet: vi.fn((key: string, expires?: number) => `https://r2.test/get/${key}?exp=${expires}`),
  headObject: vi.fn(async (): Promise<{ size: number; contentType: string; etag: string } | null> => ({ size: 5000, contentType: "video/mp4", etag: '"e"' })),
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));
const worker = vi.hoisted(() => ({ fetch: vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 202 })) }));
vi.stubGlobal("fetch", worker.fetch);

import type { BrandAccess } from "@/lib/editor/external-cut";
import type { ToolContext } from "@/lib/mcp/run-tool";
import { finishCutUpload, listCutsTool } from "@/lib/mcp/tools/reels";
import { patchCut } from "@/lib/reels/stores/review";
import { saveCloudClips } from "@/lib/reels/cloud-render";
import { finishUpload, startUpload, type StartUploadInput } from "@/lib/reels/uploads";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let clip: string;
const accessOf = (s: Seeded): BrandAccess => ({ workspaceId: s.workspaceId, brandId: s.brandId, userId: s.user.userId });
const ctxOf = (s: Seeded): ToolContext => ({ user: s.user, workspaceId: s.workspaceId, role: "organization_admin", level: "write", brand: { id: s.brandId, slug: s.slug, name: "x", workspaceId: s.workspaceId, role: "organization_admin" } });
const details = (over: Partial<StartUploadInput> = {}): StartUploadInput => ({ title: "Beach", seconds: 6, sizeBytes: 5000, mode: "music", job: "beach", cutId: "cut-a", hookOptions: ["Sunny day"], ...over });
const rowOf = async (id: string) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id)))[0];
const assetRow = async (id: string) => (await db.select().from(schema.assets).where(eq(schema.assets.id, id)))[0];
async function libraryVideo(s: { workspaceId: string }, brandId: string, over: Partial<typeof schema.assets.$inferInsert> = {}): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(schema.assets).values({ id, brandId, kind: "video", label: "Wide shot", storageUrl: `r2://ws/${s.workspaceId}/library/${id}-a.mov`, durationSec: 10, ...over });
  return id;
}
const shots = (id: string) => [{ asset_id: id, in: 0, dur: 3, speed: 1 }, { asset_id: id, in: 4, dur: 6, speed: 2, crop_x: 0.25, sound: true }];
/** A start with a sound bed (the default shots keep their own sound in one shot, which needs it). */
const BED = { sizeBytes: 5000, contentType: "audio/mp4" as const };
const started = async (over: Partial<StartUploadInput> = {}) => (await startUpload(accessOf(a), details({ bed: BED, ...over }))).cutRef;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  clip = await libraryVideo(a, a.brandId);
  vi.clearAllMocks();
});

describe("finish_cut_upload with clips", () => {
  it("stores the list (and the hook options) and asks for the web copy once", async () => {
    const ref = await started();
    const out = await finishCutUpload.handler({ cut_ref: ref, clips: shots(clip) }, ctxOf(a));
    expect(out).toMatchObject({ cut_ref: ref, version: 1 });
    const row = await rowOf(ref);
    expect(row.cut.clips).toEqual({
      list: [{ assetId: clip, in: 0, dur: 3, speed: 1 }, { assetId: clip, in: 4, dur: 6, speed: 2, cropX: 0.25, sound: true }],
      bed: { key: row.cut.clips!.bed!.key, sizeBytes: 5000, contentType: "audio/mp4" },
    });
    expect(row.cut.hookOptions).toEqual(["Sunny day"]);
    expect(worker.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = worker.fetch.mock.calls[0];
    expect(url).toBe("https://render.test");
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer render-secret");
    const job = JSON.parse(init?.body as string) as Record<string, unknown>;
    const asset = await assetRow(clip);
    expect(job).toEqual({
      kind: "proxy",
      jobId: asset.webCopyJobId,
      source: { url: `https://r2.test/get/ws/${a.workspaceId}/library/${clip}-a.mov?exp=3600` },
      output: { url: `https://r2.test/put/ws/${a.workspaceId}/webcopy/${clip}.mp4?exp=3600`, contentType: "video/mp4" },
      callbackUrl: "https://app.nekter.test/api/media/render",
    });
    expect(asset).toMatchObject({ webCopyStatus: "pending", webCopyKey: null });

    // A second cut using the same video does not ask again while the first request is fresh.
    await finishUpload(accessOf(a), await started({ cutId: "cut-b" }), shots(clip));
    expect(worker.fetch).toHaveBeenCalledTimes(1);
  });

  it("treats another brand's asset, another workspace's asset and an archived one exactly like a missing one, and changes nothing", async () => {
    const partner = await seedRestrictedStaff(db, a, "00000000-0000-4000-8000-0000000000cc");
    const otherBrand = await libraryVideo(a, partner.allowedBrandId);
    const otherWorkspace = await libraryVideo(b, b.brandId);
    const archived = await libraryVideo(a, a.brandId, { archived: true });
    const missing = crypto.randomUUID();
    const ref = await started();
    const messages: string[] = [];
    for (const id of [otherBrand, otherWorkspace, archived, missing]) {
      const err = (await finishUpload(accessOf(a), ref, shots(id)).catch((e: Error) => e)) as Error;
      messages.push(err.message.replace(id, "<id>"));
    }
    expect(new Set(messages).size).toBe(1);
    expect(messages[0]).toMatch(/^Clip 1 names asset <id>, which is not a video in this brand's library/);
    expect((await rowOf(ref)).status).toBe("pending");
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it("refuses a shot past the end of its video, and shots that do not add up to the video", async () => {
    const ref = await started();
    // The library keeps whole seconds (10 here, for a clip that may really be 10.9 s): 0.4 s past it is fine, 1.5 s is not.
    await expect(finishUpload(accessOf(a), ref, [{ asset_id: clip, in: 8.5, dur: 3, speed: 1 }, { asset_id: clip, in: 0, dur: 3, speed: 1 }])).rejects.toThrow("Clip 1 runs past the end of its footage.");
    await expect(finishUpload(accessOf(a), ref, [{ asset_id: clip, in: 0, dur: 3, speed: 1 }])).rejects.toThrow(/add up to 3s but the video is 6s/);
    await expect(finishUpload(accessOf(a), ref, [{ asset_id: clip, in: 0, dur: 6, speed: 0 }])).rejects.toThrow(/Clip 1: A clip's speed must be more than 0/);
    // An unknown length is left to the render.
    const unknown = await libraryVideo(a, a.brandId, { durationSec: null });
    await finishUpload(accessOf(a), ref, [{ asset_id: unknown, in: 100, dur: 6, speed: 1 }]);
    expect((await rowOf(ref)).cut.clips?.list).toHaveLength(1);
  });

  it("accepts a shot ending 0.4 s past the whole-second length the library stores", async () => {
    const ref = await started();
    await finishUpload(accessOf(a), ref, [{ asset_id: clip, in: 7.4, dur: 3, speed: 1 }, { asset_id: clip, in: 0, dur: 3, speed: 1 }]);
    expect((await rowOf(ref)).cut.clips?.list[0]).toEqual({ assetId: clip, in: 7.4, dur: 3, speed: 1 });
  });

  it("checks the sound bed: needed for sound shots, the exact size, kept and counted with the list", async () => {
    const noBed = await started({ bed: undefined });
    await expect(finishUpload(accessOf(a), noBed, shots(clip))).rejects.toThrow(/keep their own sound .* sound bed/);
    // Without sound shots no bed is needed, and none is stored.
    await finishUpload(accessOf(a), noBed, [{ asset_id: clip, in: 0, dur: 6, speed: 1 }]);
    expect((await rowOf(noBed)).cut.clips).toEqual({ list: [{ assetId: clip, in: 0, dur: 6, speed: 1 }] });

    const start = await startUpload(accessOf(a), details({ cutId: "cut-bed", bed: { sizeBytes: 777, contentType: "audio/mpeg" } }));
    expect(start.bedUploadUrl).toMatch(new RegExp(`^https://r2\\.test/put/ws/${a.workspaceId}/reels/${start.cutRef}/v1-bed-[0-9a-f-]+\\.mp3\\?exp=3600$`));
    expect(start.bedUploadHeaders).toEqual({ "Content-Type": "audio/mpeg" });
    // The video is 5000 bytes as declared; the bed is not.
    await expect(finishUpload(accessOf(a), start.cutRef, shots(clip))).rejects.toThrow("The sound bed that arrived is 5000 bytes but the bed's size_bytes said 777.");
    r2.headObject.mockImplementation(async (key?: unknown) => ({ size: String(key).includes("-bed-") ? 777 : 5000, contentType: "x", etag: '"e"' }));
    try {
      await finishUpload(accessOf(a), start.cutRef, shots(clip));
    } finally {
      r2.headObject.mockImplementation(async () => ({ size: 5000, contentType: "video/mp4", etag: '"e"' }));
    }
    const bed = (await rowOf(start.cutRef)).cut.clips!.bed!;
    expect(bed).toMatchObject({ sizeBytes: 777, contentType: "audio/mpeg" });
    const [media] = await db.select().from(schema.mediaObjects).where(eq(schema.mediaObjects.r2Key, bed.key));
    expect(media).toMatchObject({ sizeBytes: 777, contentType: "audio/mpeg", brandId: a.brandId, filename: "cut-bed-v1-bed.mp3" });
    expect(JSON.stringify((await listCutsTool.handler({}, ctxOf(a))) as object)).not.toContain(bed.key);

    // A bed sent without clips is not kept.
    const plain = await started({ cutId: "cut-plain-bed" });
    await finishUpload(accessOf(a), plain);
    expect((await rowOf(plain)).cut.clips).toBeUndefined();
    expect(await db.select().from(schema.mediaObjects).where(sql`${schema.mediaObjects.r2Key} like ${`%/${plain}/%-bed-%`}`)).toEqual([]);
  });

  it("clears the list when the next version comes without clips", async () => {
    const first = await started();
    await finishUpload(accessOf(a), first, shots(clip));
    expect((await rowOf(first)).cut.clips).toBeDefined();
    const second = await started();
    expect(second).toBe(first);
    await finishUpload(accessOf(a), second);
    expect((await rowOf(first)).cut.clips).toBeUndefined();
    // The earlier bed's object and media row stay (nothing is deleted); the cut just no longer names it.
    expect((await db.select().from(schema.mediaObjects).where(sql`${schema.mediaObjects.r2Key} like ${`%/${first}/v1-bed-%`}`))).toHaveLength(1);
  });
});

describe("finish_cut_upload with a colour grade (lut)", () => {
  const graded = (id: string) => [{ asset_id: id, in: 0, dur: 3, speed: 1, lut: "nikon-nlog-to-rec709" }, { asset_id: id, in: 4, dur: 3, speed: 1 }];
  const scopeOf = (s: Seeded) => ({ workspaceId: s.workspaceId, brandId: s.brandId, slug: s.slug });

  it("stores a known lut on its clip, shows it in list_cuts, and refuses a name that is not on the list", async () => {
    const ref = await started({ bed: undefined });
    await finishCutUpload.handler({ cut_ref: ref, clips: graded(clip) }, ctxOf(a));
    expect((await rowOf(ref)).cut.clips?.list).toEqual([{ assetId: clip, in: 0, dur: 3, speed: 1, lut: "nikon-nlog-to-rec709" }, { assetId: clip, in: 4, dur: 3, speed: 1 }]);
    const listed = (await listCutsTool.handler({}, ctxOf(a))) as { cuts: Array<{ clips: unknown }> };
    expect(JSON.stringify(listed.cuts[0].clips)).toContain('"lut":"nikon-nlog-to-rec709"');

    const bad = await started({ bed: undefined, cutId: "cut-bad" });
    await expect(finishCutUpload.handler({ cut_ref: bad, clips: [{ asset_id: clip, in: 0, dur: 6, speed: 1, lut: "../../etc/passwd" }] }, ctxOf(a))).rejects.toThrow(/^Clip 1: lut must be one of dji-dlogm-to-rec709/);
    expect((await rowOf(bad)).status).toBe("pending");
  });

  it("applies the stored grade again when the reviewer edits the clips in the app, and not to a shot of another asset", async () => {
    const other = await libraryVideo(a, a.brandId);
    const ref = await started({ bed: undefined });
    await finishUpload(accessOf(a), ref, [...graded(clip).slice(0, 1), { asset_id: other, in: 0, dur: 3, speed: 1 }]);
    worker.fetch.mockClear();
    // The editor sends clips without grades: the other asset's shot first (reordered), then two shots of the graded asset (one trimmed).
    const edited = [{ file: other, in: 4, dur: 3, speed: 1 }, { file: clip, in: 0.5, dur: 2.5, speed: 1 }, { file: clip, in: 1, dur: 1, speed: 1 }];
    await saveCloudClips(scopeOf(a), ref, edited, a.user.userId, false, "https://app.nekter.test");
    const post = worker.fetch.mock.calls.find(([, init]) => init?.method === "POST");
    const job = JSON.parse(post![1]!.body as string) as { clips: Array<{ lut?: { url: string } }> };
    const lut = `https://r2.test/get/shared/luts/nikon-nlog-to-rec709.cube?exp=`;
    expect(job.clips.map((c) => c.lut?.url.startsWith(lut) ?? false)).toEqual([false, true, true]);
    expect((await rowOf(ref)).cut.clips?.render?.list.map((c) => c.lut)).toEqual([undefined, "nikon-nlog-to-rec709", "nikon-nlog-to-rec709"]);
  });
});

describe("list_cuts for a cut with cloud clips", () => {
  it("gives the shots in play order and notes that name the asset and its seconds", async () => {
    const ref = await started();
    await finishUpload(accessOf(a), ref, shots(clip));
    await patchCut({ workspaceId: a.workspaceId, brandId: a.brandId, slug: a.slug }, ref, { action: "request_changes", note: "Brighter", clipNotes: [{ clip: 2, from: 3, to: 6, text: "Hold this longer" }] }, false);
    const { cuts } = (await listCutsTool.handler({}, ctxOf(a))) as { cuts: Array<Record<string, unknown>> };
    const cut = cuts.find((c) => c.cutRef === ref)!;
    expect(cut.clips).toEqual([
      { asset_id: clip, in: 0, dur: 3, speed: 1, crop_x: null, sound: false },
      { asset_id: clip, in: 4, dur: 6, speed: 2, crop_x: 0.25, sound: true },
    ]);
    expect(cut.note).toBe(`Brighter\nClip 2 (asset ${clip} "Wide shot", 4.0s to 10.0s of the footage): Hold this longer`);
    const plain = await started({ cutId: "cut-plain" });
    await finishUpload(accessOf(a), plain);
    expect(((await listCutsTool.handler({}, ctxOf(a))) as { cuts: Array<Record<string, unknown>> }).cuts.find((c) => c.cutRef === plain)?.clips).toBe(null);
  });
});
