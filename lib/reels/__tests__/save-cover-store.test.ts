/**
 * "Use current frame" / "Confirm cover": save_cover writes the frame on the cut at once. Same in-memory database as
 * cloud-store.test.ts; R2 is mocked.
 */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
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
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
const r2 = vi.hoisted(() => ({ presignGet: vi.fn((key: string, expires?: number) => `https://r2.test/get/${key}?exp=${expires}`) }));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));

import { acceptCut, patchCut } from "@/lib/reels/stores/review";

let db: TestDb;
let a: Seeded;
let ref: string;
const scope = () => ({ workspaceId: a.workspaceId, brandId: a.brandId, slug: a.slug });
const cutOf = async () => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref)))[0].cut;
const toFinal = () => acceptCut(scope(), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
const set = async (change: Record<string, unknown>) =>
  db.update(schema.reelCuts).set({ cut: { ...(await cutOf()), ...change } }).where(eq(schema.reelCuts.id, ref));
const save = (coverAt: number) => patchCut(scope(), ref, { action: "save_cover", coverAt }, false);

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  ref = await seedReelCut(db, a, "Alpha");
});

describe("save_cover", () => {
  it("saves the frame as confirmed and drops a library photo cover", async () => {
    await toFinal();
    await set({ coverAssetId: "00000000-0000-4000-8000-000000000001" });
    const view = await save(2.5);
    expect(view.coverAt).toBe(2.5);
    expect(view.coverConfirmedAt).toBeTruthy();
    const cut = await cutOf();
    expect(cut.coverAt).toBe(2.5);
    expect(cut.coverConfirmedAt).toBeTruthy();
    expect(cut).not.toHaveProperty("coverAssetId");
  });

  it("is refused outside Final review", async () => {
    await expect(save(1)).rejects.toThrow(/not in Final review/);
    expect((await cutOf()).coverConfirmedAt).toBeUndefined();
  });

  it("is refused on a picture post", async () => {
    await toFinal();
    await set({ kind: "carousel" });
    await expect(save(1)).rejects.toThrow(/first picture is the cover/);
  });

  it("is refused for a negative time or one past the end", async () => {
    await toFinal();
    await expect(save(-1)).rejects.toThrow(/which frame/);
    await expect(save((await cutOf()).seconds + 5)).rejects.toThrow(/outside the video/);
    expect((await cutOf()).coverConfirmedAt).toBeUndefined();
  });

  it("save_choices confirms the cover it saves, and sending back drops the confirmation", async () => {
    await toFinal();
    await patchCut(scope(), ref, { action: "save_choices", caption: "c", mode: "normal", coverAt: 1 }, false);
    expect((await cutOf()).coverConfirmedAt).toBeTruthy();
    await patchCut(scope(), ref, { action: "request_changes", note: "shorter" }, false);
    expect((await cutOf()).coverConfirmedAt).toBeUndefined();
  });
});
