/**
 * After an original is replaced by a smaller copy, its MD5 matches no asset any more: the folder import and the upload
 * check must still treat it as already in the library, so re-importing the same folder does not bring the original back.
 * In-memory database; nothing real is touched.
 */
import { sql } from "drizzle-orm";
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

import { findAssetsByMd5 } from "@/lib/assets/content-hash";
import { classifyFile } from "@/lib/library-import/paths";
import { buildPlan, countSkips, type PlannedKind, type ScannedFile } from "@/lib/library-import/plan";
import { libraryHashes } from "@/scripts/import-library/run";

const OLD = "0".repeat(32);
const NEW = "c".repeat(32);
let db: TestDb;
let a: Seeded;
let b: Seeded;

async function replacedAsset(s: Seeded, archived = false) {
  const id = crypto.randomUUID();
  await db.insert(schema.assets).values({ id, brandId: s.brandId, kind: "video", label: "Sunset bar", storageUrl: `r2://ws/${s.workspaceId}/library/${id}-copy-${NEW}.mp4`, contentMd5: NEW, archived });
  await db.insert(schema.assetReplacedFiles).values({ assetId: id, workspaceId: s.workspaceId, brandId: s.brandId, oldKey: `ws/${s.workspaceId}/library/${id}-clip.mov`, oldSizeBytes: 100, oldMd5: OLD, newKey: `ws/${s.workspaceId}/library/${id}-copy-${NEW}.mp4`, newSizeBytes: 20, newMd5: NEW, replacedBy: "owner" });
  return id;
}

const file = (rel: string): ScannedFile => {
  const c = classifyFile(rel.split("/").pop()!);
  if (!("type" in c)) throw new Error("test file must be media");
  return { rel, bytes: 100, type: c.type, kind: c.type.kind as PlannedKind, event: { name: "Event", folderMonth: "2026-05", canonicalFolder: "2026-05 Event", fromAlias: false }, section: "events", captureSource: "unknown", containerSource: null, capturedAt: null };
};

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Bravo", "00000000-0000-4000-8000-00000000000b");
});

describe("import dedup against replaced originals", () => {
  it("counts the original's MD5 as already in the library, so re-importing the folder skips it", async () => {
    await replacedAsset(a);
    const hashes = await libraryHashes(a.brandId);
    expect(hashes.has(OLD)).toBe(true);
    expect(hashes.has(NEW)).toBe(true);
    const f = file("2026-05 Event/clip.mov");
    const plan = buildPlan([f], { onlyPrefix: "" }, new Set(), new Map(), undefined, { byRel: new Map([[f.rel, OLD]]), inLibrary: hashes, deleted: new Set() });
    expect(plan.items).toEqual([]);
    expect(countSkips(plan.skipped).in_library).toBe(1);
  });

  it("only within the brand, and not for an archived asset", async () => {
    await replacedAsset(b);
    expect((await libraryHashes(a.brandId)).has(OLD)).toBe(false);
    await replacedAsset(a, true);
    expect((await libraryHashes(a.brandId)).has(OLD)).toBe(false);
  });

  it("the upload check names the asset that holds the copy", async () => {
    const id = await replacedAsset(a);
    expect(await findAssetsByMd5(a.brandId, [OLD])).toEqual([{ md5: OLD, assetId: id, title: "Sunset bar" }]);
    expect(await findAssetsByMd5(b.brandId, [OLD])).toEqual([]);
  });
});
