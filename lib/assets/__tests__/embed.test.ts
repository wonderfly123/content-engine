/**
 * embedAssets against a real (in-memory) Postgres, Voyage mocked: hash-skip, in-place update, failures swallowed.
 */
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
const voyage = vi.hoisted(() => ({ configured: true, embedDocuments: vi.fn() }));
vi.mock("@/lib/embeddings/voyage", async () => ({
  ...(await vi.importActual<typeof import("@/lib/embeddings/voyage")>("@/lib/embeddings/voyage")),
  voyageConfigured: () => voyage.configured,
  embedDocuments: (t: string[]) => voyage.embedDocuments(t),
}));

import { embedAsset, embedAssets, embedEventAssets } from "../embed";

let db: TestDb;
let brandId: string;
let eventId: string;
let one: string;
let two: string;
const fake = (n: number) => Array.from({ length: 512 }, (_, i) => (i === 0 ? n : 0));
const stored = async (id: string) => (await db.select({ v: schema.assets.embedding, h: schema.assets.embeddedTextHash }).from(schema.assets).where(eq(schema.assets.id, id)))[0];

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const a: Seeded = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  [{ id: brandId }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Library", slug: "library", status: "active" }).returning();
  [{ id: eventId }] = await db.insert(schema.assetEvents).values({ brandId, name: "Aloha", client: "Aloha Co", eventType: "festival", notes: "Pool bar" }).returning();
  const base = { brandId, kind: "image" as const, storageUrl: "https://x.test/a.jpg" };
  [{ id: one }, { id: two }] = await db.insert(schema.assets).values([{ ...base, label: "Toast", eventId }, { ...base, label: "Dancing", eventId }]).returning({ id: schema.assets.id });
});

beforeEach(() => {
  voyage.configured = true;
  voyage.embedDocuments.mockReset().mockImplementation(async (texts: string[]) => texts.map((_, i) => fake(i + 1)));
});

describe("embedAssets", () => {
  it("embeds the text as a document and saves the vector with the text's hash", async () => {
    expect(await embedAsset(one)).toEqual({ embedded: 1, skipped: 0, failed: 0 });
    expect(voyage.embedDocuments).toHaveBeenCalledWith(["Toast\nEvent: Aloha (Aloha Co, festival)\nPool bar"]);
    const row = await stored(one);
    expect(row.v).toHaveLength(512);
    expect(row.h).toMatch(/^[0-9a-f]{64}$/);
  });

  it("skips an asset whose text has not changed since its vector was made", async () => {
    expect(await embedAsset(one)).toEqual({ embedded: 0, skipped: 1, failed: 0 });
    expect(voyage.embedDocuments).not.toHaveBeenCalled();
  });

  it("embeds again when the text changed, replacing the vector in place", async () => {
    const before = await stored(one);
    await db.update(schema.assets).set({ label: "Toast at sunset" }).where(eq(schema.assets.id, one));
    expect(await embedAsset(one)).toMatchObject({ embedded: 1 });
    const after = await stored(one);
    expect(after.h).not.toBe(before.h);
    expect(voyage.embedDocuments.mock.calls[0][0][0]).toContain("Toast at sunset");
  });

  it("a change to the event's notes re-embeds every asset of the event, and only those that changed", async () => {
    await embedAssets([two]);
    voyage.embedDocuments.mockClear();
    await db.update(schema.assetEvents).set({ notes: "Pool bar and DJ" }).where(eq(schema.assetEvents.id, eventId));
    expect(await embedEventAssets(eventId)).toEqual({ embedded: 2, skipped: 0, failed: 0 });
    expect(voyage.embedDocuments).toHaveBeenCalledTimes(1);
    expect(voyage.embedDocuments.mock.calls[0][0]).toHaveLength(2);
  });

  it("keeps the old vector, and does not throw, when Voyage fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const before = await stored(one);
    await db.update(schema.assets).set({ label: "Changed again" }).where(eq(schema.assets.id, one));
    voyage.embedDocuments.mockRejectedValue(new Error("Voyage answered HTTP 503."));
    expect(await embedAsset(one)).toMatchObject({ embedded: 0, failed: 1 });
    expect(await stored(one)).toEqual(before);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does nothing, not even a database read, without a Voyage key", async () => {
    voyage.configured = false;
    await db.update(schema.assets).set({ label: "No key" }).where(eq(schema.assets.id, two));
    expect(await embedAsset(two)).toEqual({ embedded: 0, skipped: 0, failed: 0 });
    expect(voyage.embedDocuments).not.toHaveBeenCalled();
  });

  it("an asset with no text at all is skipped, not embedded", async () => {
    const [{ id }] = await db.insert(schema.assets).values({ brandId, kind: "image", storageUrl: "https://x.test/e.jpg", label: "" }).returning({ id: schema.assets.id });
    expect(await embedAsset(id)).toEqual({ embedded: 0, skipped: 1, failed: 0 });
  });
});
