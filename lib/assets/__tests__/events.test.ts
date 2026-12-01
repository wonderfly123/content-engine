/**
 * Events against a real (in-memory) Postgres: one source of truth for name and month, rewritten in the assets'
 * leading tags; empty-only fills that never overwrite what a person edited; asset moves between events.
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

import { assignAssetEvent, ensureEvent, EventNameTakenError, fillEventFacts, listEvents, updateEvent, updateEventSchema, withEventTags } from "../events";
import { getAssetRow } from "../list";

let db: TestDb;
let a: Seeded;
let brandId: string;

const tagsOf = async (id: string) => (await db.select({ t: schema.assets.tags }).from(schema.assets).where(eq(schema.assets.id, id)))[0].t;
const newAsset = async (tags: string[], eventId: string | null = null) =>
  (await db.insert(schema.assets).values({ brandId, kind: "image", label: "x", storageUrl: "r2://x", tags, eventId }).returning())[0].id;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  if (!a) a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  [{ id: brandId }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: `Lib ${Math.random()}`, slug: `lib-${Math.random()}`, status: "active" }).returning();
});

describe("withEventTags", () => {
  it("puts the new name and month first and drops the old ones, keeping the rest in order", () => {
    expect(withEventTags(["Old", "2026-05", "crowd", "wide"], { name: "Old", month: "2026-05" }, { name: "New", month: "2026-06" })).toEqual(["New", "2026-06", "crowd", "wide"]);
    expect(withEventTags(["crowd"], null, { name: "New", month: null })).toEqual(["New", "crowd"]);
    expect(withEventTags(["Old", "2026-05", "crowd"], { name: "Old", month: "2026-05" }, null)).toEqual(["crowd"]);
  });
});

describe("ensureEvent", () => {
  it("makes an event once per name, ignoring case, and says whether it is new", async () => {
    const first = await ensureEvent(brandId, { name: "Sun Bum x Aloha", month: "2023-11" });
    const again = await ensureEvent(brandId, { name: "sun bum x ALOHA", month: "2030-01" });
    expect(first.created).toBe(true);
    expect(again).toMatchObject({ created: false, event: { id: first.event.id, month: "2023-11" } });
  });

  it("allows the same name in another brand", async () => {
    const [other] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "O", slug: `o-${Math.random()}`, status: "active" }).returning();
    expect((await ensureEvent(brandId, { name: "Same" })).created).toBe(true);
    expect((await ensureEvent(other.id, { name: "Same" })).created).toBe(true);
  });
});

describe("fillEventFacts: empty and unedited only", () => {
  it("fills empty facts and never overwrites one, or one a person edited", async () => {
    const { event } = await ensureEvent(brandId, { name: "Catalina Wedding", month: "2024-04" });
    await fillEventFacts(event.id, { client: null, eventType: "wedding", month: "2030-01" });
    let [row] = await db.select().from(schema.assetEvents).where(eq(schema.assetEvents.id, event.id));
    expect(row).toMatchObject({ client: null, eventType: "wedding", month: "2024-04" }); // month kept, null client stays empty
    await fillEventFacts(event.id, { client: "Someone", eventType: "corporate" });
    [row] = await db.select().from(schema.assetEvents).where(eq(schema.assetEvents.id, event.id));
    expect(row).toMatchObject({ client: "Someone", eventType: "wedding" }); // type not overwritten

    // A person clears the client on purpose: the field is edited, so it stays empty.
    await updateEvent(event.id, brandId, { client: null });
    await fillEventFacts(event.id, { client: "AI guess" });
    [row] = await db.select().from(schema.assetEvents).where(eq(schema.assetEvents.id, event.id));
    expect(row.client).toBeNull();
    expect(row.editedFields).toContain("client");
  });
});

describe("updateEvent", () => {
  it("renames and re-dates the event for every asset, and rewrites their leading tags", async () => {
    const { event } = await ensureEvent(brandId, { name: "Tarte", month: "2026-02" });
    const one = await newAsset(["Tarte", "2026-02", "crowd"], event.id);
    const two = await newAsset(["Tarte", "2026-02", "pouring", "my own"], event.id);
    const other = await newAsset(["Tarte", "2026-02"], null); // not of the event: untouched

    const row = await updateEvent(event.id, brandId, { name: "Tarte - Trippin", month: "2026-03", client: "Tarte", eventType: "brand_activation", usageRights: "needs_client_ok", notes: "Ask Dana first", eventDate: "2026-03-01" });
    expect(row).toMatchObject({ name: "Tarte - Trippin", month: "2026-03", client: "Tarte", usageRights: "needs_client_ok", eventDate: "2026-03-01", notes: "Ask Dana first" });
    expect(new Set(row!.editedFields)).toEqual(new Set(["name", "month", "client", "eventType", "usageRights", "notes", "eventDate"]));
    expect(await tagsOf(one)).toEqual(["Tarte - Trippin", "2026-03", "crowd"]);
    expect(await tagsOf(two)).toEqual(["Tarte - Trippin", "2026-03", "pouring", "my own"]);
    expect(await tagsOf(other)).toEqual(["Tarte", "2026-02"]);
    // The assets read the new name through the event: there is no second copy.
    expect(await getAssetRow(one, brandId)).toMatchObject({ eventName: "Tarte - Trippin", eventMonth: "2026-03" });
  });

  it("refuses a name another event of the brand has (any case), and changes nothing", async () => {
    const { event } = await ensureEvent(brandId, { name: "A" });
    await ensureEvent(brandId, { name: "Taken" });
    await expect(updateEvent(event.id, brandId, { name: "TAKEN" })).rejects.toBeInstanceOf(EventNameTakenError);
    expect((await db.select().from(schema.assetEvents).where(eq(schema.assetEvents.id, event.id)))[0].name).toBe("A");
    // Changing only the case of its own name is fine.
    expect((await updateEvent(event.id, brandId, { name: "a" }))?.name).toBe("a");
  });

  it("is null for an event of another brand", async () => {
    const { event } = await ensureEvent(brandId, { name: "Mine" });
    expect(await updateEvent(event.id, a.brandId, { notes: "x" })).toBeNull();
  });

  it("validates the patch", () => {
    for (const bad of [{ name: "" }, { month: "2026-13" }, { eventDate: "2026-02-30" }, { eventDate: "Feb 3" }, { eventType: "party" }, { usageRights: "maybe" }, { client: "" }, { surprise: 1 }]) {
      expect(updateEventSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(updateEventSchema.safeParse({ client: null, eventDate: null, month: null, usageRights: null, eventType: null, notes: null }).success).toBe(true);
  });
});

describe("assignAssetEvent", () => {
  it("files an asset under a named event (made if new) and fixes its leading tags", async () => {
    const id = await newAsset(["crowd"]);
    const made = await assignAssetEvent(id, brandId, "Hydration Pop-Up", "2026-05");
    expect(made).toMatchObject({ name: "Hydration Pop-Up", month: "2026-05" });
    expect(await tagsOf(id)).toEqual(["Hydration Pop-Up", "2026-05", "crowd"]);
    expect(await getAssetRow(id, brandId)).toMatchObject({ eventName: "Hydration Pop-Up" });
    // Naming an existing event (any case) joins it and does not make another; a month does not change an existing one.
    const id2 = await newAsset(["wide"]);
    const joined = await assignAssetEvent(id2, brandId, "hydration pop-up", "2030-01");
    expect(joined?.id).toBe(made?.id);
    expect(joined?.month).toBe("2026-05");
    expect((await listEvents(brandId))).toHaveLength(1);
  });

  it("moves between events and off an event", async () => {
    const id = await newAsset(["crowd"]);
    await assignAssetEvent(id, brandId, "One", "2026-01");
    await assignAssetEvent(id, brandId, "Two", "2026-02");
    expect(await tagsOf(id)).toEqual(["Two", "2026-02", "crowd"]);
    expect(await assignAssetEvent(id, brandId, null)).toBeNull();
    expect(await tagsOf(id)).toEqual(["crowd"]);
    expect(await getAssetRow(id, brandId)).toMatchObject({ eventId: null, eventName: null });
  });

  it("is null for an asset of another brand", async () => {
    const id = await newAsset([]);
    expect(await assignAssetEvent(id, a.brandId, "X")).toBeNull();
  });
});

describe("listEvents", () => {
  it("counts live assets per event, newest month first, empty events included", async () => {
    const { event: e1 } = await ensureEvent(brandId, { name: "Older", month: "2026-01" });
    const { event: e2 } = await ensureEvent(brandId, { name: "Newer", month: "2026-06" });
    await ensureEvent(brandId, { name: "Empty", month: null });
    await newAsset([], e1.id);
    await newAsset([], e2.id);
    await newAsset([], e2.id);
    await db.insert(schema.assets).values({ brandId, kind: "image", label: "gone", storageUrl: "r2://x", eventId: e2.id, archived: true });
    expect((await listEvents(brandId)).map((e) => [e.name, e.assetCount])).toEqual([["Newer", 2], ["Older", 1], ["Empty", 0]]);
  });
});
