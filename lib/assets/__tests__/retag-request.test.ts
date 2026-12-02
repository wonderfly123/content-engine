/**
 * "Tag again" from the app against a real (in-memory) Postgres: finished videos are queued like any other asset, Posted
 * ones never are, and an event's assets can be queued by the event (the event dialog's "Tag these again").
 */
import { eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedWorkspace, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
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
const asked = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("@/lib/media/describe", async () => ({ ...(await vi.importActual<typeof import("@/lib/media/describe")>("@/lib/media/describe")), requestDescribe: vi.fn(async (id: string) => void asked.ids.push(id)) }));
vi.mock("@/lib/assets/tagging-alerts", () => ({ sendTaggingDigest: vi.fn(async () => undefined) }));

import { eventAssetIds, queueRetag, retagBodySchema } from "../retag-request";

let db: TestDb;
let a: Seeded;
let brandId: string;
let eventId: string;
const ids: Record<string, string> = {};

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  [{ id: brandId }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Lib", slug: "lib", status: "active" }).returning();
  [{ id: eventId }] = await db.insert(schema.assetEvents).values({ brandId, name: "Holiday Market", month: "2026-12", notes: "Cider in pumpkins." }).returning();
  const base = { brandId, storageUrl: "r2://x", source: "uploaded" as const, kind: "video" as const };
  const rows = await db.insert(schema.assets).values([
    { ...base, label: "Clip", eventId },
    { ...base, label: "Finished", section: "finished_edits", sourcePath: "finished/cloud:j:c", eventId },
    { ...base, label: "Posted", section: "finished_edits", source: "imported_from_post" as const, eventId },
    { ...base, label: "Still tagging", eventId, describeStatus: "pending" as const },
    { ...base, label: "Archived", eventId, archived: true },
    { ...base, label: "Logo", kind: "logo" as const, eventId },
  ]).returning({ id: schema.assets.id, label: schema.assets.label });
  for (const r of rows) ids[r.label] = r.id;
});

describe("queueRetag", () => {
  it("includes a finished video, and never a posted one or a logo", async () => {
    const queued = await queueRetag(brandId, [ids.Clip, ids.Finished, ids.Posted, ids.Logo], "http://localhost");
    expect(queued.sort()).toEqual([ids.Clip, ids.Finished].sort());
    await vi.waitFor(() => expect(asked.ids.sort()).toEqual([ids.Clip, ids.Finished].sort()));
    const [fin] = await db.select().from(schema.assets).where(eq(schema.assets.id, ids.Finished));
    expect(fin).toMatchObject({ describeStatus: "pending", section: "finished_edits" });
  });
});

describe("tag an event's assets again", () => {
  it("takes the event's assets that are not archived, posted, a logo or still tagging, the longest untagged first", async () => {
    await db.update(schema.assets).set({ describeStatus: null }).where(inArray(schema.assets.id, [ids.Clip, ids.Finished]));
    const out = await eventAssetIds(brandId, eventId);
    expect(out.remaining).toBe(0);
    expect(out.ids).not.toContain(ids.Posted);
    expect(out.ids).not.toContain(ids.Archived);
    expect(out.ids).not.toContain(ids["Still tagging"]);
    expect(out.ids).not.toContain(ids.Logo);
    expect(out.ids).toContain(ids.Finished);
  });

  it("is a body the bulk endpoint accepts, beside the list and failed forms", () => {
    const b = "00000000-0000-4000-8000-0000000000b1";
    expect(retagBodySchema.safeParse({ brandId: b, eventId: b }).success).toBe(true);
    expect(retagBodySchema.safeParse({ brandId: b, failed: true }).success).toBe(true);
    expect(retagBodySchema.safeParse({ brandId: b, eventId: "nope" }).success).toBe(false);
  });
});
