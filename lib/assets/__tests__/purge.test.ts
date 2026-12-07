/**
 * Permanent deletion of assets (lib/assets/purge.ts): what is kept, which storage keys may be deleted,
 * and what happens when storage fails. In-memory database; R2 is mocked, nothing real is touched.
 */
import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});

const r2 = vi.hoisted(() => ({ deleteObject: vi.fn(async (_key: string): Promise<void> => undefined) }));
vi.mock("@/lib/storage/r2", async () => {
  const actual = await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2");
  return { ...actual, ...r2 };
});

import { forgetDeletedImportHashes, forgetDeletedImportPaths, IMPORT_SKIP_CAP, readDeletedImportHashes, readDeletedImportPaths, rememberDeletedImportHashes, rememberDeletedImportPaths } from "@/lib/assets/import-skip";
import { keyFromUrl, purgeAssets } from "@/lib/assets/purge";
import { workspaceStorageBytes } from "@/lib/limits/storage";
import { StorageRequestError } from "@/lib/storage/r2";

let db: TestDb;
let a: Seeded;
let b: Seeded;

const deletedKeys = () => r2.deleteObject.mock.calls.map((c) => c[0]);
const rowOf = async (id: string) => (await db.select().from(schema.assets).where(eq(schema.assets.id, id)))[0];

async function addAsset(values: Partial<typeof schema.assets.$inferInsert> = {}) {
  const id = crypto.randomUUID();
  const [row] = await db
    .insert(schema.assets)
    .values({ id, brandId: a.brandId, kind: "image", label: "x", storageUrl: `r2://ws/${a.workspaceId}/library/${id}-photo.jpg`, thumbnailUrl: `r2://ws/${a.workspaceId}/frames/${id}-thumb.jpg`, sizeBytes: 500, ...values })
    .returning();
  return row;
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Bravo", "00000000-0000-4000-8000-00000000000b");
  vi.clearAllMocks();
  r2.deleteObject.mockImplementation(async () => undefined);
});

const run = (assetIds: string[]) => purgeAssets({ brandId: a.brandId, workspaceId: a.workspaceId, assetIds });

describe("purgeAssets", () => {
  it("deletes every object of an asset, then its row", async () => {
    const x = await addAsset();
    const out = await run([x.id]);
    expect(out).toEqual({ deleted: [x.id], skipped: [], failed: [] });
    expect(new Set(deletedKeys())).toEqual(
      new Set([`ws/${a.workspaceId}/library/${x.id}-photo.jpg`, `ws/${a.workspaceId}/frames/${x.id}-thumb.jpg`, `ws/${a.workspaceId}/frames/${x.id}-sheet.jpg`]),
    );
    expect(await rowOf(x.id)).toBeUndefined();
  });

  it("keeps an asset used in a draft, and deletes nothing of it", async () => {
    const out = await run([a.assetId]);
    expect(out.skipped).toEqual([{ id: a.assetId, reason: "in_use" }]);
    expect(out.deleted).toEqual([]);
    expect(r2.deleteObject).not.toHaveBeenCalled();
    expect(await rowOf(a.assetId)).toBeDefined();
  });

  it("keeps an asset a campaign plan would use", async () => {
    const x = await addAsset();
    const [campaign] = await db.insert(schema.campaigns).values({ workspaceId: a.workspaceId, brandId: a.brandId, conversationId: a.conversationId }).returning();
    await db.insert(schema.campaignItems).values({ campaignId: campaign.id, brandId: a.brandId, position: 1, title: "t", lengthSec: 30, format: "reel", assetIds: [x.id], postAt: new Date() });
    const out = await run([x.id]);
    expect(out.skipped).toEqual([{ id: x.id, reason: "in_use" }]);
    expect(r2.deleteObject).not.toHaveBeenCalled();
    expect(await rowOf(x.id)).toBeDefined();
  });

  it("also deletes a replaced asset's kept original and remembers the original's fingerprint", async () => {
    const x = await addAsset({ kind: "video", contentMd5: "c".repeat(32) });
    const oldKey = `ws/${a.workspaceId}/library/${x.id}-clip.mov`;
    await db.insert(schema.assetReplacedFiles).values({ assetId: x.id, workspaceId: a.workspaceId, brandId: a.brandId, oldKey, oldSizeBytes: 900, oldMd5: "0".repeat(32), newKey: x.storageUrl.slice(5), newSizeBytes: 500, newMd5: "c".repeat(32), replacedBy: "owner" });
    expect((await run([x.id])).deleted).toEqual([x.id]);
    expect(deletedKeys()).toContain(oldKey);
    expect(new Set(await readDeletedImportHashes(a.brandId))).toEqual(new Set(["c".repeat(32), "0".repeat(32)]));
  });

  it("answers not_found for another brand's asset and leaves it alone", async () => {
    const out = await run([b.assetId, crypto.randomUUID()]);
    expect(out.deleted).toEqual([]);
    expect(out.skipped.map((s) => s.reason)).toEqual(["not_found", "not_found"]);
    expect(r2.deleteObject).not.toHaveBeenCalled();
    expect(await rowOf(b.assetId)).toBeDefined();
  });

  it("never deletes a key outside the workspace, and keeps the row", async () => {
    const other = await addAsset({ storageUrl: `r2://ws/${b.workspaceId}/library/${crypto.randomUUID()}-theirs.jpg` });
    const tricky = await addAsset({ storageUrl: `r2://ws/${a.workspaceId}/library/../../${b.workspaceId}/library/theirs.jpg` });
    const bare = await addAsset({ storageUrl: "r2://music/library/track.mp3" });
    const out = await run([other.id, tricky.id, bare.id]);
    expect(out.deleted).toEqual([]);
    expect(out.failed.map((f) => f.reason)).toEqual(["storage_key_outside_workspace", "storage_key_outside_workspace", "storage_key_outside_workspace"]);
    expect(r2.deleteObject).not.toHaveBeenCalled();
    for (const x of [other, tricky, bare]) expect(await rowOf(x.id)).toBeDefined();
  });

  it("keeps the row when storage really fails", async () => {
    const x = await addAsset();
    r2.deleteObject.mockRejectedValue(new StorageRequestError("delete", 500, "InternalError"));
    const out = await run([x.id]);
    expect(out.deleted).toEqual([]);
    expect(out.failed).toEqual([{ id: x.id, reason: expect.stringContaining("500") }]);
    expect(await rowOf(x.id)).toBeDefined();
  });

  it("treats an object that is already gone as deleted", async () => {
    const x = await addAsset();
    r2.deleteObject.mockRejectedValue(new StorageRequestError("delete", 404, "NoSuchKey"));
    const out = await run([x.id]);
    expect(out.deleted).toEqual([x.id]);
    expect(await rowOf(x.id)).toBeUndefined();
  });

  it("does not delete files that are not on R2, but still removes the row", async () => {
    const x = await addAsset({ storageUrl: "https://abc.public.blob.vercel-storage.com/a.jpg", thumbnailUrl: "https://files.test/t.jpg" });
    const out = await run([x.id]);
    expect(out.deleted).toEqual([x.id]);
    expect(deletedKeys().every((k) => k.startsWith(`ws/${a.workspaceId}/frames/${x.id}-`))).toBe(true);
    expect(await rowOf(x.id)).toBeUndefined();
  });

  it("frees the storage a chat clip took, through its media object", async () => {
    const [media] = await db.select().from(schema.mediaObjects).where(eq(schema.mediaObjects.id, a.mediaId));
    const x = await addAsset({ kind: "video", storageUrl: `r2://${media.r2Key}`, thumbnailUrl: null, mediaObjectId: media.id, sizeBytes: media.sizeBytes });
    const before = await workspaceStorageBytes(a.workspaceId);
    const out = await run([x.id]);
    expect(out.deleted).toEqual([x.id]);
    expect(deletedKeys()).toContain(media.r2Key);
    const [after] = await db.select().from(schema.mediaObjects).where(and(eq(schema.mediaObjects.id, media.id)));
    expect(after.deletedAt).not.toBeNull();
    expect(await workspaceStorageBytes(a.workspaceId)).toBe(before - media.sizeBytes);
  });
});

describe("keyFromUrl", () => {
  const ws = "11111111-1111-4111-8111-111111111111";
  it("accepts keys under the workspace and ignores urls that are not R2", () => {
    expect(keyFromUrl(`r2://ws/${ws}/library/a.jpg`, ws)).toEqual({ ok: true, key: `ws/${ws}/library/a.jpg` });
    expect(keyFromUrl("https://example.com/a.jpg", ws)).toEqual({ ok: true, key: null });
    expect(keyFromUrl(null, ws)).toEqual({ ok: true, key: null });
  });
  it("refuses other workspaces, path tricks and prefix lookalikes", () => {
    for (const bad of [`r2://ws/${ws}/../x`, `r2://ws/${ws}//x`, `r2://ws/${ws}x/a`, `r2://ws/${ws}/`, "r2://ws/other/a", `r2://ws/${ws}/a\\b`]) {
      expect(keyFromUrl(bad, ws)).toEqual({ ok: false, reason: "storage_key_outside_workspace" });
    }
  });
});

describe("purge remembers folder-import paths", () => {
  const list = () => readDeletedImportPaths(a.brandId);

  it("adds the deleted asset's source_path to the brand's list, once, and ignores app uploads and finished videos", async () => {
    const x = await addAsset({ sourcePath: "2026-05 Event/x.jpg" });
    const y = await addAsset({ sourcePath: "app-upload/batch/y.jpg" });
    const z = await addAsset({ sourcePath: "finished/z.mp4" });
    const w = await addAsset({ sourcePath: null });
    await run([x.id, y.id, z.id, w.id]);
    expect(await list()).toEqual(["2026-05 Event/x.jpg"]);
    // The same path again (a re-imported file deleted a second time) is not doubled; other settings are kept.
    const x2 = await addAsset({ sourcePath: "2026-05 Event/x.jpg" });
    const q = await addAsset({ sourcePath: "2026-06 Other/q.jpg" });
    await run([x2.id, q.id]);
    expect(await list()).toEqual(["2026-05 Event/x.jpg", "2026-06 Other/q.jpg"]);
  });

  it("keeps the brand's other settings and does not touch another brand", async () => {
    await db.update(schema.brands).set({ settingsJson: { chatsEnabled: false } }).where(eq(schema.brands.id, a.brandId));
    const x = await addAsset({ sourcePath: "2026-05 Event/x.jpg" });
    await run([x.id]);
    const [row] = await db.select().from(schema.brands).where(eq(schema.brands.id, a.brandId));
    expect(row.settingsJson).toMatchObject({ chatsEnabled: false, importSkipPaths: ["2026-05 Event/x.jpg"] });
    expect(await readDeletedImportPaths(b.brandId)).toEqual([]);
  });

  it("does not list an asset that was kept (in use) or failed", async () => {
    await db.update(schema.assets).set({ sourcePath: "2026-05 Event/used.jpg" }).where(eq(schema.assets.id, a.assetId));
    await run([a.assetId]);
    expect(await list()).toEqual([]);
  });

  it("survives a failing update: the purge still succeeds", async () => {
    const x = await addAsset({ sourcePath: "2026-05 Event/x.jpg" });
    const exec = vi.spyOn(db, "execute").mockRejectedValueOnce(new Error("boom"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const out = await run([x.id]);
    exec.mockRestore();
    expect(out.deleted).toEqual([x.id]);
    expect(await rowOf(x.id)).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("caps the list at 20,000, dropping the oldest", async () => {
    expect(IMPORT_SKIP_CAP).toBe(20_000);
    const old = Array.from({ length: IMPORT_SKIP_CAP }, (_, i) => `2026-01 Bulk/${i}.jpg`);
    await rememberDeletedImportPaths(a.brandId, old);
    expect((await list()).length).toBe(IMPORT_SKIP_CAP);
    await rememberDeletedImportPaths(a.brandId, ["2026-02 New/a.jpg", "2026-02 New/b.jpg"]);
    const after = await list();
    expect(after.length).toBe(IMPORT_SKIP_CAP);
    expect(after.slice(-2)).toEqual(["2026-02 New/a.jpg", "2026-02 New/b.jpg"]);
    expect(after[0]).toBe("2026-01 Bulk/2.jpg");
  }, 60_000);

  it("forgets paths the importer brought back", async () => {
    await rememberDeletedImportPaths(a.brandId, ["p/1.jpg", "p/2.jpg", "p/3.jpg"]);
    await forgetDeletedImportPaths(a.brandId, ["p/2.jpg", "not/there.jpg"]);
    expect(await list()).toEqual(["p/1.jpg", "p/3.jpg"]);
  });
});


const md5 = (c: string) => c.repeat(32);

describe("purge remembers what a file contained", () => {
  const hashes = () => readDeletedImportHashes(a.brandId);

  it("adds the content fingerprint of ANY deleted file: a manual upload, a folder import, a finished video; not one without a fingerprint", async () => {
    const upload = await addAsset({ sourcePath: "app-upload/u1/a.jpg", contentMd5: md5("a") });
    const folder = await addAsset({ sourcePath: "2026-05 Event/x.jpg", contentMd5: md5("b") });
    const finished = await addAsset({ sourcePath: "finished/z.mp4", contentMd5: md5("c") });
    const none = await addAsset({ sourcePath: "2026-05 Event/y.jpg", contentMd5: null });
    await run([upload.id, folder.id, finished.id, none.id]);
    expect(await hashes()).toEqual([md5("a"), md5("b"), md5("c")]);
    // Paths are still recorded for folder imports only.
    expect(await readDeletedImportPaths(a.brandId)).toEqual(["2026-05 Event/x.jpg", "2026-05 Event/y.jpg"]);
  });

  it("does not list the fingerprint of an asset that was kept or failed, nor touch another brand", async () => {
    await db.update(schema.assets).set({ contentMd5: md5("d") }).where(eq(schema.assets.id, a.assetId));
    await run([a.assetId]); // in use: kept
    const sick = await addAsset({ contentMd5: md5("e") });
    r2.deleteObject.mockRejectedValue(new StorageRequestError("delete", 500, "InternalError"));
    await run([sick.id]);
    expect(await hashes()).toEqual([]);
    expect(await readDeletedImportHashes(b.brandId)).toEqual([]);
  });

  it("writes each list once per call, and a failing update does not fail the purge", async () => {
    const xs = await Promise.all([1, 2, 3].map((i) => addAsset({ sourcePath: `2026-05 E/${i}.jpg`, contentMd5: md5(String(i)) })));
    const exec = vi.spyOn(db, "execute");
    await run(xs.map((x) => x.id));
    expect(exec).toHaveBeenCalledTimes(2); // one for paths, one for fingerprints
    exec.mockRejectedValue(new Error("boom"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const y = await addAsset({ contentMd5: md5("9") });
    expect((await run([y.id])).deleted).toEqual([y.id]);
    exec.mockRestore();
    warn.mockRestore();
  });

  it("de-duplicates, forgets on request, keeps other settings and caps at 20,000", async () => {
    await rememberDeletedImportHashes(a.brandId, [md5("1"), md5("2"), md5("1"), "not-a-hash"]);
    expect(await hashes()).toEqual([md5("1"), md5("2")]);
    await forgetDeletedImportHashes(a.brandId, [md5("1").toUpperCase(), md5("f")]);
    expect(await hashes()).toEqual([md5("2")]);
    await db.update(schema.brands).set({ settingsJson: { chatsEnabled: false, importSkipPaths: ["p"] } }).where(eq(schema.brands.id, a.brandId));
    await rememberDeletedImportHashes(a.brandId, [md5("3")]);
    const [row] = await db.select().from(schema.brands).where(eq(schema.brands.id, a.brandId));
    expect(row.settingsJson).toMatchObject({ chatsEnabled: false, importSkipPaths: ["p"], importSkipHashes: [md5("3")] });
    const many = Array.from({ length: IMPORT_SKIP_CAP + 5 }, (_, i) => i.toString(16).padStart(32, "0"));
    await rememberDeletedImportHashes(a.brandId, many);
    const after = await hashes();
    expect(after.length).toBe(IMPORT_SKIP_CAP);
    expect(after.at(-1)).toBe(many.at(-1));
  }, 60_000);
});

describe("purgeAssets under concurrency keeps every rule", () => {
  const frames = (id: string) => `ws/${a.workspaceId}/frames/${id}-`;

  it("sorts a mixed batch (more than one group) into the right buckets, in the order given", async () => {
    const ok = await Promise.all(Array.from({ length: 8 }, () => addAsset()));
    const outside = await addAsset({ storageUrl: `r2://ws/${b.workspaceId}/library/${crypto.randomUUID()}-theirs.jpg` });
    const flaky = await addAsset();
    const ghost = crypto.randomUUID();
    r2.deleteObject.mockImplementation(async (key: string) => {
      if (key.startsWith(frames(flaky.id)) && key.includes("sheet")) throw new StorageRequestError("delete", 500, "InternalError");
    });
    const order = [ok[0].id, a.assetId, ok[1].id, outside.id, ok[2].id, flaky.id, ghost, ...ok.slice(3).map((x) => x.id), b.assetId];
    const out = await run(order);
    expect(out.deleted).toEqual([ok[0], ok[1], ok[2], ...ok.slice(3)].map((x) => x.id));
    expect(out.skipped).toEqual([{ id: a.assetId, reason: "in_use" }, { id: ghost, reason: "not_found" }, { id: b.assetId, reason: "not_found" }]);
    expect(out.failed).toEqual([{ id: outside.id, reason: "storage_key_outside_workspace" }, { id: flaky.id, reason: expect.stringContaining("500") }]);
    for (const x of ok) expect(await rowOf(x.id)).toBeUndefined();
    for (const id of [a.assetId, outside.id, flaky.id, b.assetId]) expect(await rowOf(id)).toBeDefined();
    expect(deletedKeys().some((k) => k.includes(b.workspaceId))).toBe(false);
  });

  it("removes one asset's objects at the same time, and the row only after all of them are gone", async () => {
    const x = await addAsset();
    const gates: Array<() => void> = [];
    r2.deleteObject.mockImplementation((_key: string) => new Promise<void>((resolve) => void gates.push(resolve)));
    const pending = run([x.id]);
    await vi.waitFor(() => expect(gates).toHaveLength(3)); // all three requests are out before any answers
    expect(await rowOf(x.id)).toBeDefined();
    gates.slice(0, 2).forEach((g) => g());
    await new Promise((r) => setTimeout(r, 20));
    expect(await rowOf(x.id)).toBeDefined(); // two of three are not enough
    gates[2]();
    expect((await pending).deleted).toEqual([x.id]);
    expect(await rowOf(x.id)).toBeUndefined();
  });

  it("keeps the row when one of the objects fails while the others succeed", async () => {
    const x = await addAsset();
    r2.deleteObject.mockImplementation(async (key: string) => {
      if (key.includes("thumb")) throw new StorageRequestError("delete", 500, "InternalError");
    });
    const out = await run([x.id]);
    expect(out.failed).toEqual([{ id: x.id, reason: expect.stringContaining("500") }]);
    expect(await rowOf(x.id)).toBeDefined();
  });

  it("looks up what is in use once for everything, then once per group, and the re-check comes before any removal", async () => {
    const xs = await Promise.all(Array.from({ length: 13 }, () => addAsset()));
    const lookups = vi.spyOn(db, "selectDistinct");
    await run(xs.map((x) => x.id));
    expect(lookups).toHaveBeenCalledTimes(1 + 3); // 13 assets = groups of 6, 6, 1
    const lastLookupOfFirstGroup = lookups.mock.invocationCallOrder[1];
    expect(Math.min(...r2.deleteObject.mock.invocationCallOrder)).toBeGreaterThan(lastLookupOfFirstGroup);
    lookups.mockRestore();
  });

  it("an asset picked since the first look is caught by the re-check: nothing of it is removed", async () => {
    const x = await addAsset();
    const [draft] = await db.select().from(schema.drafts).where(eq(schema.drafts.brandId, a.brandId)).limit(1);
    await db.insert(schema.draftAssets).values({ draftId: draft.id, assetId: x.id, slotIndex: 7 });
    // The first look is stale: it answers "not in use" (as it would have a moment ago). Only the re-check sees the draft.
    vi.spyOn(db, "selectDistinct").mockImplementationOnce((() => ({ from: () => ({ where: async () => [] }) })) as never);
    const out = await run([x.id]);
    expect(out.skipped).toEqual([{ id: x.id, reason: "in_use" }]);
    expect(r2.deleteObject).not.toHaveBeenCalled();
    expect(await rowOf(x.id)).toBeDefined();
  });
});
