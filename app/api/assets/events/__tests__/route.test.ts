/**
 * The events routes against a real (in-memory) Postgres; who may call them is proved by the separation test.
 */
import { eq } from "drizzle-orm";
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
// Every brand and event is the caller's here; the real checks are in lib/auth/workspace.ts and the separation test.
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
    requireBrand: async (brandId: string) => ({ brandId }),
    requireOwned: async (_t: unknown, id: string) => {
      const [row] = await db.select({ brandId: schema.assetEvents.brandId }).from(schema.assetEvents).where(eq(schema.assetEvents.id, id));
      if (!row) throw new AccessError(404, "Not found.");
      return { brandId: row.brandId };
    },
  };
});

import { ensureEvent } from "@/lib/assets/events";
import { GET as list } from "../route";
import { DELETE as del, PATCH as patch } from "../[id]/route";

let db: TestDb;
let a: Seeded;
let brandId: string;
let eventId: string;

const get = (query: string) => list({ nextUrl: new URL(`http://localhost/api/assets/events?${query}`) } as never);
const edit = (id: string, body: unknown) =>
  patch(new Request("http://localhost/x", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as never, { params: Promise.resolve({ id }) });

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  [{ id: brandId }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Lib", slug: "lib", status: "active" }).returning();
  const { event } = await ensureEvent(brandId, { name: "Known Freedom Fest", month: "2026-07" });
  eventId = event.id;
  await ensureEvent(brandId, { name: "Aloha", month: "2026-06" });
  await db.insert(schema.assets).values({ brandId, kind: "image", label: "x", storageUrl: "r2://x", eventId, tags: ["Known Freedom Fest", "2026-07"] });
});

describe("GET /api/assets/events", () => {
  it("lists the brand's events with their facts and asset counts", async () => {
    const res = await get(`brandId=${brandId}`);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { events: Array<Record<string, unknown>> };
    expect(json.events.map((e) => [e.name, e.assetCount])).toEqual([["Known Freedom Fest", 1], ["Aloha", 0]]);
    expect(json.events[0]).toEqual(expect.objectContaining({ id: eventId, month: "2026-07", eventDate: null, client: null, eventType: null, usageRights: null, notes: null, editedFields: [] }));
  });

  it("needs a brand id", async () => {
    expect((await get("")).status).toBe(400);
    expect((await get("brandId=nope")).status).toBe(400);
  });
});

describe("PATCH /api/assets/events/[id]", () => {
  it("edits facts, remembers what was edited, and renames the event for its assets", async () => {
    const res = await edit(eventId, { name: "Known Freedom Fest 2026", client: "Known Freedom", eventType: "festival", usageRights: "needs_client_ok", eventDate: "2026-07-04", notes: "Drone shots need sign-off" });
    expect(res.status).toBe(200);
    const { event } = (await res.json()) as { event: Record<string, unknown> };
    expect(event).toMatchObject({ name: "Known Freedom Fest 2026", client: "Known Freedom", eventType: "festival", usageRights: "needs_client_ok", eventDate: "2026-07-04" });
    expect(event.editedFields).toEqual(expect.arrayContaining(["name", "client", "usageRights"]));
    const [asset] = await db.select({ tags: schema.assets.tags }).from(schema.assets).where(eq(schema.assets.eventId, eventId));
    expect(asset.tags).toEqual(["Known Freedom Fest 2026", "2026-07"]);
  });

  it("answers 409 for a name the brand already uses, 400 for a bad body, 404 for an unknown event", async () => {
    expect((await edit(eventId, { name: "aloha" })).status).toBe(409);
    for (const bad of [{}, { month: "July" }, { usageRights: "yes" }, { eventType: "party" }, { name: "" }, { extra: true }]) expect((await edit(eventId, bad)).status, JSON.stringify(bad)).toBe(400);
    await expect(edit("66666666-6666-4666-8666-666666666666", { notes: "x" })).rejects.toMatchObject({ status: 404 });
  });

  it("clears a fact with null", async () => {
    const res = await edit(eventId, { usageRights: null, client: null });
    expect(((await res.json()) as { event: Record<string, unknown> }).event).toMatchObject({ usageRights: null, client: null });
  });
});

describe("DELETE /api/assets/events/[id]", () => {
  const remove = (id: string, brand: string) =>
    del({ nextUrl: new URL(`http://localhost/api/assets/events/${id}?brandId=${brand}`) } as never, { params: Promise.resolve({ id }) });

  it("detaches the assets, strips the event's name and month tags, keeps their other tags, and removes the event", async () => {
    const { event } = await ensureEvent(brandId, { name: "Doomed Fest", month: "2026-03" });
    const [inEvent, other] = await db
      .insert(schema.assets)
      .values([
        { brandId, kind: "image", label: "a", storageUrl: "r2://a", eventId: event.id, tags: ["Doomed Fest", "2026-03", "crowd", "sunset"] },
        { brandId, kind: "image", label: "b", storageUrl: "r2://b", eventId: event.id, tags: ["Doomed Fest", "2026-03"] },
      ])
      .returning();
    // A foreign brand (or one that does not own the event) finds nothing to delete.
    const [otherBrand] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Other", slug: "other", status: "active" }).returning();
    expect((await remove(event.id, otherBrand.id)).status).toBe(404);
    expect((await db.select().from(schema.assetEvents).where(eq(schema.assetEvents.id, event.id))).length).toBe(1);

    const res = await remove(event.id, brandId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true, assetsDetached: 2 });
    const rows = await db.select().from(schema.assets).where(eq(schema.assets.brandId, brandId));
    const a1 = rows.find((r) => r.id === inEvent.id)!;
    const a2 = rows.find((r) => r.id === other.id)!;
    expect(a1.eventId).toBeNull();
    expect(a1.tags).toEqual(["crowd", "sunset"]);
    expect(a2.eventId).toBeNull();
    expect(a2.tags).toEqual([]);
    expect((await db.select().from(schema.assetEvents).where(eq(schema.assetEvents.id, event.id))).length).toBe(0);
    expect(rows.some((r) => r.label === "x")).toBe(true);
  });

  it("answers 404 for an unknown event and 400 without a brand", async () => {
    expect((await remove("66666666-6666-4666-8666-666666666666", brandId)).status).toBe(404);
    expect((await del({ nextUrl: new URL("http://localhost/x") } as never, { params: Promise.resolve({ id: eventId }) })).status).toBe(400);
  });
});
