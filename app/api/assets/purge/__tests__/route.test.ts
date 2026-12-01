/**
 * POST /api/assets/purge: the body is checked, and a brand outside the caller's workspace is refused before anything is deleted.
 * In-memory database; R2 is mocked.
 */
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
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

const r2 = vi.hoisted(() => ({ deleteObject: vi.fn(async (_key: string): Promise<void> => undefined) }));
vi.mock("@/lib/storage/r2", async () => {
  const actual = await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2");
  return { ...actual, ...r2 };
});

import { POST } from "../route";

let db: TestDb;
let a: Seeded;
let b: Seeded;

const post = (body: unknown) =>
  POST(new NextRequest("http://localhost/api/assets/purge", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
const uuids = (n: number) => Array.from({ length: n }, () => crypto.randomUUID());

async function addAsset(brandId: string, workspaceId: string) {
  const id = crypto.randomUUID();
  await db.insert(schema.assets).values({ id, brandId, kind: "image", label: "x", storageUrl: `r2://ws/${workspaceId}/library/${id}-p.jpg`, sizeBytes: 5 });
  return id;
}

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Bravo", "00000000-0000-4000-8000-00000000000b");
  state.current = a.user;
  vi.clearAllMocks();
});

describe("POST /api/assets/purge", () => {
  it("rejects a request without confirm: true", async () => {
    const id = await addAsset(a.brandId, a.workspaceId);
    for (const body of [{ brandId: a.brandId, assetIds: [id] }, { brandId: a.brandId, assetIds: [id], confirm: false }, { brandId: a.brandId, assetIds: [id], confirm: "true" }]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(r2.deleteObject).not.toHaveBeenCalled();
    expect(await db.select().from(schema.assets).where(eq(schema.assets.id, id))).toHaveLength(1);
  });

  it("rejects an empty list, more than 200 ids and ids that are not uuids", async () => {
    expect((await post({ brandId: a.brandId, assetIds: [], confirm: true })).status).toBe(400);
    expect((await post({ brandId: a.brandId, assetIds: uuids(201), confirm: true })).status).toBe(400);
    expect((await post({ brandId: a.brandId, assetIds: ["nope"], confirm: true })).status).toBe(400);
    expect(r2.deleteObject).not.toHaveBeenCalled();
  });

  it("refuses a brand outside the caller's workspace and deletes nothing", async () => {
    const theirs = await addAsset(b.brandId, b.workspaceId);
    const res = await post({ brandId: b.brandId, assetIds: [theirs], confirm: true });
    expect(res.status).toBe(404);
    expect(r2.deleteObject).not.toHaveBeenCalled();
    expect(await db.select().from(schema.assets).where(eq(schema.assets.id, theirs))).toHaveLength(1);
  });

  it("refuses a signed-out caller", async () => {
    state.current = null;
    expect((await post({ brandId: a.brandId, assetIds: uuids(1), confirm: true })).status).toBe(401);
  });

  it("deletes the caller's asset, keeps one in use, and reports both", async () => {
    const id = await addAsset(a.brandId, a.workspaceId);
    const res = await post({ brandId: a.brandId, assetIds: [id, a.assetId], confirm: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: [id], skipped: [{ id: a.assetId, reason: "in_use" }], failed: [] });
    expect(await db.select().from(schema.assets).where(eq(schema.assets.id, id))).toHaveLength(0);
    expect(await db.select().from(schema.assets).where(eq(schema.assets.id, a.assetId))).toHaveLength(1);
  });
});
