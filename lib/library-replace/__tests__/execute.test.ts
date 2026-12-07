/**
 * Replacing library originals with --execute, undo, and removing originals: in-memory database (the separation test's
 * world); storage, MD5 and pictures are fakes, nothing real is touched.
 */
import { eq, sql } from "drizzle-orm";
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

import { replacedOriginalHashes, storedLeftovers } from "../db";
import { runReplace, runUndo, type Deps } from "../execute";
import type { CopyEntry } from "../plan";
import { planRemoval, removeOriginals } from "../remove";
import { parseSidecar } from "../sidecar";

const MD5 = "c".repeat(32);
const OLD_MD5 = "0".repeat(32);
let db: TestDb;
let a: Seeded;
let b: Seeded;

/** A fake R2: objects by key with their size and ETag; and a log of every step, in order. */
function fakes() {
  const objects = new Map<string, { size: number; etag: string }>();
  const steps: string[] = [];
  const deps: Deps = {
    head: vi.fn(async (key: string) => {
      steps.push(`head ${key.split("/").pop()}`);
      return objects.get(key) ?? null;
    }),
    upload: vi.fn(async (key: string, _file: string, size: number) => {
      steps.push(`upload ${key.split("/").pop()}`);
      objects.set(key, { size, etag: `"${MD5}"` });
    }),
    md5: vi.fn(async () => {
      steps.push("md5");
      return MD5;
    }),
    remakePictures: vi.fn(async (_id: string, source: string | null) => {
      steps.push(`pictures ${source ? "copy" : "stored"}`);
      return { ok: true };
    }),
  };
  const remove = vi.fn(async (key: string) => {
    steps.push(`remove ${key.split("/").pop()}`);
    objects.delete(key);
  });
  return { objects, steps, deps, storage: { head: deps.head, remove } };
}

async function addVideo(s: Seeded, over: Partial<typeof schema.assets.$inferInsert> = {}) {
  const id = crypto.randomUUID();
  const [row] = await db
    .insert(schema.assets)
    .values({
      id, brandId: s.brandId, kind: "video", label: "Sunset bar", description: "A bar at sunset", tags: ["Event", "bar"], storageUrl: `r2://ws/${s.workspaceId}/library/${id}-clip.mov`,
      thumbnailUrl: `r2://ws/${s.workspaceId}/frames/${id}-thumb.jpg`, sizeBytes: 100_000_000, contentMd5: OLD_MD5, durationSec: 13, width: 3840, height: 2160, mimeType: "video/quicktime",
      webCopyStatus: "ready", webCopyKey: `ws/${s.workspaceId}/webcopy/${id}.mp4`, webCopySizeBytes: 5000, ...over,
    })
    .returning();
  return row;
}

function entryFor(id: string, side: Record<string, unknown> = {}): CopyEntry {
  const p = parseSidecar({ source: { size_bytes: 100_000_000, duration: 12.5, fps: 29.97, width: 3840, height: 2160 }, decision: "copy made", output_bytes: 20_000_000, checks: { all_ok: true }, ...side });
  if (!p.ok) throw new Error(p.error);
  return { id, sidecar: p.sidecar, sidecarError: null, copyPath: `/copies/${id}.mp4`, copyBytes: 20_000_000, probe: { durationSec: 12.5, fps: 29.97, width: 1920, height: 1080 }, probeError: null };
}

const scopeOf = (s: Seeded) => ({ brandId: s.brandId, workspaceId: s.workspaceId });
const rowOf = async (id: string) => (await db.select().from(schema.assets).where(eq(schema.assets.id, id)))[0];
const swapsOf = async (id: string) => db.select().from(schema.assetReplacedFiles).where(eq(schema.assetReplacedFiles.assetId, id));
const newKeyOf = (s: Seeded, id: string) => `ws/${s.workspaceId}/library/${id}-copy-${MD5}.mp4`;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Bravo", "00000000-0000-4000-8000-00000000000b");
});

describe("--execute", () => {
  it("checks, uploads, verifies, swaps in one go, then resets the web copy and remakes the pictures, in that order", async () => {
    const x = await addVideo(a);
    const before = await rowOf(x.id);
    const f = fakes();
    const [out] = await runReplace(scopeOf(a), [entryFor(x.id)], "owner", f.deps);
    expect(out).toMatchObject({ result: "replaced", oldBytes: 100_000_000, newBytes: 20_000_000, uploaded: true, etagChecked: true, followUps: { webCopy: "done", pictures: "done" } });
    const name = `${x.id}-copy-${MD5}.mp4`;
    expect(f.steps).toEqual(["md5", `head ${name}`, `upload ${name}`, `head ${name}`, "pictures copy"]);

    const row = await rowOf(x.id);
    expect(row).toMatchObject({ storageUrl: `r2://${newKeyOf(a, x.id)}`, sizeBytes: 20_000_000, width: 1920, height: 1080, mimeType: "video/mp4", contentMd5: MD5, durationSec: 13, webCopyStatus: "none", webCopyKey: null });
    // Nothing else on the row changes: id, label, description, tags, event, thumbnail url stay.
    for (const k of ["id", "label", "description", "tags", "eventId", "thumbnailUrl", "brandId", "aiJson", "describeStatus", "embedding", "createdAt"] as const) expect(row[k]).toEqual(before[k]);
    const [swap] = await swapsOf(x.id);
    expect(swap).toMatchObject({ workspaceId: a.workspaceId, brandId: a.brandId, oldKey: `ws/${a.workspaceId}/library/${x.id}-clip.mov`, oldSizeBytes: 100_000_000, oldMd5: OLD_MD5, oldWidth: 3840, oldMimeType: "video/quicktime", newKey: newKeyOf(a, x.id), newSizeBytes: 20_000_000, newMd5: MD5, replacedBy: "owner", oldRemovedAt: null, picturesStatus: "done" });
    expect(swap.webCopyResetAt).not.toBeNull();
    // The original is never deleted by this command.
    expect(f.storage.remove).not.toHaveBeenCalled();
    expect(await storedLeftovers(a.workspaceId)).toMatchObject({ originals: 1, originalBytes: 100_000_000 });
  });

  it("fills an empty duration only", async () => {
    const x = await addVideo(a, { durationSec: null });
    await runReplace(scopeOf(a), [entryFor(x.id)], "owner", fakes().deps);
    expect((await rowOf(x.id)).durationSec).toBe(13);
    expect((await swapsOf(x.id))[0].durationFilled).toBe(true);
  });

  it("leaves the asset untouched when the upload does not verify", async () => {
    const x = await addVideo(a);
    const f = fakes();
    f.deps.upload = vi.fn(async (key: string) => void f.objects.set(key, { size: 19, etag: `"${MD5}"` }));
    const [out] = await runReplace(scopeOf(a), [entryFor(x.id)], "owner", f.deps);
    expect(out).toMatchObject({ result: "failed", step: "verify upload" });
    expect((await rowOf(x.id)).storageUrl).toBe(x.storageUrl);
    expect(await swapsOf(x.id)).toEqual([]);
  });

  it("leaves the asset untouched when R2's MD5 of the copy differs", async () => {
    const x = await addVideo(a);
    const f = fakes();
    f.deps.upload = vi.fn(async (key: string, _p: string, size: number) => void f.objects.set(key, { size, etag: `"${"d".repeat(32)}"` }));
    expect((await runReplace(scopeOf(a), [entryFor(x.id)], "owner", f.deps))[0]).toMatchObject({ result: "failed", step: "verify upload" });
    expect((await rowOf(x.id)).storageUrl).toBe(x.storageUrl);
  });

  it("leaves the asset untouched when the database fails after the upload, and the re-run does not upload twice or insert twice", async () => {
    const x = await addVideo(a);
    const f = fakes();
    const spy = vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("connection lost"));
    expect((await runReplace(scopeOf(a), [entryFor(x.id)], "owner", f.deps))[0]).toMatchObject({ result: "failed", step: "swap" });
    spy.mockRestore();
    expect((await rowOf(x.id)).storageUrl).toBe(x.storageUrl);
    expect(await swapsOf(x.id)).toEqual([]);
    expect(f.deps.upload).toHaveBeenCalledTimes(1);

    expect((await runReplace(scopeOf(a), [entryFor(x.id)], "owner", f.deps))[0]).toMatchObject({ result: "replaced", uploaded: false });
    expect(f.deps.upload).toHaveBeenCalledTimes(1);
    expect((await runReplace(scopeOf(a), [entryFor(x.id)], "owner", f.deps))[0]).toMatchObject({ result: "already_replaced", followUps: { webCopy: "skipped", pictures: "skipped" } });
    expect(f.deps.upload).toHaveBeenCalledTimes(1);
    expect(await swapsOf(x.id)).toHaveLength(1);
  });

  it("records a failed follow-up and retries only it on the next run", async () => {
    const x = await addVideo(a);
    const f = fakes();
    f.deps.remakePictures = vi.fn(async () => ({ ok: false, error: "ffmpeg is not available on this machine" }));
    expect((await runReplace(scopeOf(a), [entryFor(x.id)], "owner", f.deps))[0]).toMatchObject({ result: "replaced", followUps: { webCopy: "done", pictures: "failed" } });
    expect((await swapsOf(x.id))[0]).toMatchObject({ picturesStatus: "failed", picturesError: "ffmpeg is not available on this machine" });
    f.deps.remakePictures = vi.fn(async () => ({ ok: true }));
    expect((await runReplace(scopeOf(a), [entryFor(x.id)], "owner", f.deps))[0]).toMatchObject({ result: "already_replaced", followUps: { webCopy: "skipped", pictures: "done" } });
    expect((await swapsOf(x.id))[0].picturesStatus).toBe("done");
  });

  it("refuses an asset that changed since the copy was made, and a copy longer or bigger than the asset", async () => {
    const changed = await addVideo(a, { sizeBytes: 90_000_000 });
    const longer = await addVideo(a);
    const bigger = await addVideo(a, { sizeBytes: 15_000_000 });
    const f = fakes();
    const long = entryFor(longer.id);
    long.probe = { ...long.probe!, durationSec: 14 };
    const big = entryFor(bigger.id, { source: { size_bytes: 15_000_000, duration: 12.5, fps: 29.97 } });
    const out = await runReplace(scopeOf(a), [entryFor(changed.id), long, big], "owner", f.deps);
    expect(out.map((o) => o.result)).toEqual(["skipped", "skipped", "skipped"]);
    expect(JSON.stringify(out[0])).toContain("changed_since_copy");
    expect(JSON.stringify(out[1])).toContain("duration_mismatch");
    expect(JSON.stringify(out[2])).toContain("not_smaller");
    expect(f.deps.upload).not.toHaveBeenCalled();
  });

  it("checks an original over 2 GB (no size on the row) against R2", async () => {
    const x = await addVideo(a, { sizeBytes: null });
    const f = fakes();
    const big = entryFor(x.id, { source: { size_bytes: 3_000_000_000, duration: 12.5, fps: 29.97 } });
    expect((await runReplace(scopeOf(a), [big], "owner", f.deps))[0]).toMatchObject({ result: "skipped" });
    f.objects.set(`ws/${a.workspaceId}/library/${x.id}-clip.mov`, { size: 3_000_000_000, etag: null as unknown as string });
    expect((await runReplace(scopeOf(a), [big], "owner", f.deps))[0]).toMatchObject({ result: "replaced", oldBytes: 3_000_000_000 });
    expect((await swapsOf(x.id))[0].oldSizeBytes).toBe(3_000_000_000);
  });

  it("treats another brand's or workspace's asset id as not found", async () => {
    const theirs = await addVideo(b);
    const f = fakes();
    const [out] = await runReplace(scopeOf(a), [entryFor(theirs.id)], "owner", f.deps);
    expect(out).toMatchObject({ result: "skipped" });
    expect(JSON.stringify(out)).toContain("not_found");
    expect(f.deps.upload).not.toHaveBeenCalled();
    expect((await rowOf(theirs.id)).storageUrl).toBe(theirs.storageUrl);
  });
});

describe("--undo", () => {
  it("points the asset back at its kept original and remakes the pictures from it", async () => {
    const x = await addVideo(a, { durationSec: null });
    const f = fakes();
    f.objects.set(`ws/${a.workspaceId}/library/${x.id}-clip.mov`, { size: 100_000_000, etag: "x" });
    await runReplace(scopeOf(a), [entryFor(x.id)], "owner", f.deps);
    expect(await runUndo(scopeOf(a), [x.id], "owner", false, f.deps)).toEqual([{ id: x.id, result: "would_undo" }]);
    expect((await rowOf(x.id)).contentMd5).toBe(MD5);

    const [out] = await runUndo(scopeOf(a), [x.id], "owner", true, f.deps);
    expect(out).toMatchObject({ result: "undone", followUps: { webCopy: "done", pictures: "done" } });
    expect(f.steps.at(-1)).toBe("pictures stored");
    expect(await rowOf(x.id)).toMatchObject({ storageUrl: x.storageUrl, sizeBytes: 100_000_000, width: 3840, height: 2160, mimeType: "video/quicktime", contentMd5: OLD_MD5, durationSec: null });
    expect((await swapsOf(x.id))[0].undoneAt).not.toBeNull();
    // Undone: nothing to undo again; the importer still knows the original is in the library.
    expect((await runUndo(scopeOf(a), [x.id], "owner", true, f.deps))[0]).toMatchObject({ result: "refused" });
    expect(await replacedOriginalHashes(a.brandId)).toEqual(new Set([OLD_MD5]));
    // A later run may replace it again (a new swap row).
    expect((await runReplace(scopeOf(a), [entryFor(x.id)], "owner", f.deps))[0]).toMatchObject({ result: "replaced", uploaded: false });
    expect(await swapsOf(x.id)).toHaveLength(2);
  });

  it("refuses when the original is gone from R2, was removed, or is another brand's", async () => {
    const x = await addVideo(a);
    const f = fakes();
    await runReplace(scopeOf(a), [entryFor(x.id)], "owner", f.deps);
    expect((await runUndo(scopeOf(a), [x.id], "owner", true, f.deps))[0]).toMatchObject({ result: "refused", reason: "the original is not in R2" });
    expect((await runUndo(scopeOf(b), [x.id], "owner", true, f.deps))[0]).toMatchObject({ result: "refused" });
    await db.update(schema.assetReplacedFiles).set({ oldRemovedAt: new Date() });
    expect((await runUndo(scopeOf(a), [x.id], "owner", true, f.deps))[0]).toMatchObject({ result: "refused", reason: "its original was already removed from R2" });
    expect((await rowOf(x.id)).contentMd5).toBe(MD5);
  });
});

describe("remove-replaced-originals", () => {
  async function replaced(s: Seeded, f: ReturnType<typeof fakes>) {
    const x = await addVideo(s);
    f.objects.set(`ws/${s.workspaceId}/library/${x.id}-clip.mov`, { size: 100_000_000, etag: "x" });
    await runReplace(scopeOf(s), [entryFor(x.id)], "owner", f.deps);
    return x;
  }

  it("dry run shows exactly what would go; --execute removes only the listed originals and records it", async () => {
    const f = fakes();
    const listed = await replaced(a, f);
    const notListed = await replaced(a, f);
    const plan = await planRemoval(scopeOf(a), [listed.id], f.storage);
    expect(plan).toEqual([expect.objectContaining({ assetId: listed.id, oldKey: `ws/${a.workspaceId}/library/${listed.id}-clip.mov`, oldSizeBytes: 100_000_000, newPresent: true, pointsAtNew: true, refusal: null })]);
    expect(f.storage.remove).not.toHaveBeenCalled();

    expect(await removeOriginals(scopeOf(a), [listed.id], f.storage)).toEqual([{ assetId: listed.id, result: "removed", bytes: 100_000_000 }]);
    expect(f.storage.remove).toHaveBeenCalledTimes(1);
    expect(f.objects.has(`ws/${a.workspaceId}/library/${listed.id}-clip.mov`)).toBe(false);
    expect(f.objects.has(`ws/${a.workspaceId}/library/${notListed.id}-clip.mov`)).toBe(true);
    expect((await swapsOf(listed.id))[0].oldRemovedAt).not.toBeNull();
    expect((await swapsOf(notListed.id))[0].oldRemovedAt).toBeNull();
    // Removed: no second removal, no undo.
    expect((await removeOriginals(scopeOf(a), [listed.id], f.storage))[0]).toMatchObject({ result: "refused", reason: "already removed" });
    expect((await runUndo(scopeOf(a), [listed.id], "owner", true, f.deps))[0]).toMatchObject({ result: "refused" });
  });

  it("refuses an asset that moved off its copy, a copy missing from R2, and another brand's asset", async () => {
    const f = fakes();
    const moved = await replaced(a, f);
    const missing = await replaced(a, f);
    const theirs = await replaced(b, f);
    await db.update(schema.assets).set({ storageUrl: `r2://ws/${a.workspaceId}/library/${moved.id}-other.mov` }).where(eq(schema.assets.id, moved.id));
    f.objects.delete(newKeyOf(a, missing.id));
    const out = await removeOriginals(scopeOf(a), [moved.id, missing.id, theirs.id], f.storage);
    expect(out).toEqual([
      { assetId: moved.id, result: "refused", reason: "the asset no longer points at its copy" },
      { assetId: missing.id, result: "refused", reason: "the new file is missing from R2" },
      { assetId: theirs.id, result: "refused", reason: "no active replacement for this asset in this brand" },
    ]);
    expect(f.storage.remove).not.toHaveBeenCalled();
  });

  it("refuses an original another asset still points at", async () => {
    const f = fakes();
    const x = await replaced(a, f);
    await addVideo(a, { storageUrl: `r2://ws/${a.workspaceId}/library/${x.id}-clip.mov` });
    expect((await removeOriginals(scopeOf(a), [x.id], f.storage))[0]).toMatchObject({ result: "refused", reason: "an asset still points at the old file" });
  });
});
