/**
 * The search vector is made again after every edit that changes an asset's text, and only then.
 * Real routes and an in-memory Postgres; Voyage is mocked and counted.
 */
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, type TestDb } from "@/app/api/__tests__/separation/world";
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
vi.mock("@/lib/auth/workspace", async () => {
  const { db } = await import("@/lib/db");
  const { eq } = await import("drizzle-orm");
  const schema = await import("@/lib/db/schema");
  class AccessError extends Error {
    constructor(public readonly status: number, message: string) {
      super(message);
    }
  }
  return {
    AccessError,
    guard: <A extends unknown[]>(handler: (...args: A) => unknown) => handler,
    requireBrand: async (brandId: string) => ({ brandId, slug: "library", workspaceId: "w" }),
    requireOwned: async (table: typeof schema.assets | typeof schema.assetEvents, id: string) => {
      const [row] = await db.select({ brandId: table.brandId }).from(table).where(eq(table.id, id));
      if (!row) throw new AccessError(404, "Not found.");
      return { brandId: row.brandId, workspaceId: "w" };
    },
  };
});
const voyage = vi.hoisted(() => ({ embedDocuments: vi.fn() }));
vi.mock("@/lib/embeddings/voyage", async () => ({
  ...(await vi.importActual<typeof import("@/lib/embeddings/voyage")>("@/lib/embeddings/voyage")),
  voyageConfigured: () => true,
  embedDocuments: (t: string[]) => voyage.embedDocuments(t),
}));

import { fileFinishedVideo } from "@/lib/assets/finished";
import { PATCH as patchEvent } from "../events/[id]/route";
import { PATCH as patchAsset } from "../[id]/route";

let db: TestDb;
let brandId: string;
let eventId: string;
let one: string;
let two: string;
const edit = (id: string, body: unknown) =>
  patchAsset(new Request("http://localhost/x", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as never, { params: Promise.resolve({ id }) });
const editEvent = (id: string, body: unknown) =>
  patchEvent(new Request("http://localhost/x", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as never, { params: Promise.resolve({ id }) });
const calls = () => voyage.embedDocuments.mock.calls.map((c) => c[0] as string[]);
/** The embedding runs after the answer: wait for it. */
const settle = () => new Promise((r) => setTimeout(r, 50));

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  [{ id: brandId }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Library", slug: "library", status: "active" }).returning();
  [{ id: eventId }] = await db.insert(schema.assetEvents).values({ brandId, name: "Aloha", client: "Aloha Co", eventType: "festival" }).returning();
  const base = { brandId, kind: "image" as const, storageUrl: "https://x.test/a.jpg", eventId };
  [{ id: one }, { id: two }] = await db.insert(schema.assets).values([{ ...base, label: "Toast" }, { ...base, label: "Dancing" }]).returning({ id: schema.assets.id });
});

beforeEach(() => {
  voyage.embedDocuments.mockReset().mockImplementation(async (texts: string[]) => texts.map(() => Array.from({ length: 512 }, () => 0.5)));
});

describe("embedding after an edit", () => {
  it("PATCH of the title embeds the new text after the answer, and the answer carries no vector", async () => {
    const res = await edit(one, { label: "Toast at sunset" });
    expect(res.status).toBe(200);
    const body = JSON.stringify(await res.json());
    expect(body).not.toContain("embedding");
    expect(body).not.toContain("embeddedTextHash");
    await settle();
    expect(calls()).toHaveLength(1);
    expect(calls()[0][0]).toMatch(/^Toast at sunset\nEvent: Aloha \(Aloha Co, festival\)/);
    const [row] = await db.select({ h: schema.assets.embeddedTextHash }).from(schema.assets).where(eq(schema.assets.id, one));
    expect(row.h).not.toBeNull();
  });

  it("PATCH of the description, the shot attributes and the event embed; so does a section change", async () => {
    for (const body of [{ description: "Glasses up." }, { shotType: "close" }, { eventName: "Aloha Two" }, { section: "finished_edits" }]) {
      voyage.embedDocuments.mockClear();
      expect((await edit(one, body)).status).toBe(200);
      await settle();
      expect(calls(), JSON.stringify(body)).toHaveLength(1);
    }
    const text = (voyage.embedDocuments.mock.calls.at(-1) as [string[]])[0][0];
    expect(text).toContain("Finished video");
    expect(text).toContain("close-up");
    expect(text).toContain("Glasses up.");
  });

  it("an edit that changes no text (notes, a star) does not call Voyage, and a tag outside the list is skipped by the hash", async () => {
    await edit(one, { notes: "remember this", picked: true });
    await settle();
    expect(calls()).toHaveLength(0);
    await edit(one, { tags: ["something typed by hand"] });
    await settle();
    expect(calls()).toHaveLength(0);
  });

  it("an event's name, client, type or notes re-embed every one of its assets; its usage rights do not", async () => {
    await edit(one, { eventName: "Aloha" }); // back in the event with two
    await settle();
    voyage.embedDocuments.mockClear();
    expect((await editEvent(eventId, { usageRights: "public" })).status).toBe(200);
    await settle();
    expect(calls()).toHaveLength(0);
    expect((await editEvent(eventId, { notes: "Pool bar by the stage." })).status).toBe(200);
    await settle();
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toHaveLength(2);
    expect(calls()[0].every((t) => t.includes("Pool bar by the stage."))).toBe(true);
    voyage.embedDocuments.mockClear();
    await editEvent(eventId, { name: "Aloha Fest" });
    await settle();
    expect(calls()[0].every((t) => t.includes("Event: Aloha Fest"))).toBe(true);
    expect(two).toBeTruthy();
  });

  it("filing a finished video embeds it as a finished video; filing it again changes nothing, so nothing is sent", async () => {
    const input = { brandId, workspaceId: "w", key: "cut-1", origin: "cloud" as const, title: "Aloha recap", storageUrl: "https://x.test/cut.mp4" };
    const { assetId } = await fileFinishedVideo(input);
    await settle();
    expect(calls()).toHaveLength(1);
    expect(calls()[0][0]).toBe("Aloha recap\nFinished video");
    await fileFinishedVideo(input);
    await settle();
    expect(calls()).toHaveLength(1);
    expect((await db.select({ h: schema.assets.embeddedTextHash }).from(schema.assets).where(eq(schema.assets.id, assetId)))[0].h).not.toBeNull();
  });

  it("a failure of Voyage never fails the edit", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    voyage.embedDocuments.mockRejectedValue(new Error("down"));
    const res = await edit(two, { label: "Dancing till late" });
    expect(res.status).toBe(200);
    await settle();
    expect((await db.select({ l: schema.assets.label }).from(schema.assets).where(eq(schema.assets.id, two)))[0].l).toBe("Dancing till late");
  });
});
