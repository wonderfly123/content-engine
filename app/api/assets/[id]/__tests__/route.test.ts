import { describe, it, expect, beforeEach, vi } from "vitest";

const BRAND_ID = "11111111-1111-1111-1111-111111111111";
const ASSET_ID = "33333333-3333-3333-3333-333333333333";

let lastSet: Record<string, unknown> | null = null;
let updateResult: unknown[] = [];
let ownedBrand = BRAND_ID;
let ownedFails = false;

const dbMock = {
  update() {
    return {
      set(values: Record<string, unknown>) {
        lastSet = values;
        return { where: () => ({ returning: () => Promise.resolve(updateResult.slice(0, 1).map((r) => ({ id: (r as { id: string }).id }))) }) };
      },
    };
  },
};

// The event's name and month live on the event (lib/assets/events.ts, covered against a real database there).
const assignAssetEvent = vi.fn(async () => null);
const updateEvent = vi.fn(async () => null);
let current: Record<string, unknown> | null = null;
vi.mock("@/lib/assets/events", () => ({ assignAssetEvent: (...a: unknown[]) => (assignAssetEvent as (...x: unknown[]) => unknown)(...a), updateEvent: (...a: unknown[]) => (updateEvent as (...x: unknown[]) => unknown)(...a) }));
vi.mock("@/lib/assets/list", () => ({ getAssetRow: async () => current }));
vi.mock("@/lib/db", () => ({ db: dbMock }));
vi.mock("@/lib/db/schema", () => ({
  assets: { id: "id", brandId: "brand_id", $inferInsert: {} },
  draftAssets: {},
  drafts: {},
}));
vi.mock("drizzle-orm", () => ({
  and: (...a: unknown[]) => ({ _and: a }),
  eq: (a: unknown, b: unknown) => ({ _eq: [a, b] }),
  sql: Object.assign((..._: unknown[]) => ({ _sql: true }), { raw: (s: string) => ({ _raw: s }) }),
}));
vi.mock("@/lib/assets/viewable", () => ({ viewable: <T,>(row: T) => ({ ...row, viewed: true }) }));
vi.mock("@/lib/auth/workspace", () => {
  class AccessError extends Error {
    constructor(public readonly status: number, message: string) {
      super(message);
    }
  }
  return {
    AccessError,
    guard: <A extends unknown[]>(handler: (...args: A) => unknown) => handler,
    requireOwned: async () => {
      if (ownedFails) throw new AccessError(404, "Not found.");
      return { brandId: ownedBrand };
    },
  };
});

const { PATCH } = await import("../route");

function patch(body: unknown) {
  const req = new Request(`http://localhost/api/assets/${ASSET_ID}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return PATCH(req as never, { params: Promise.resolve({ id: ASSET_ID }) });
}

beforeEach(() => {
  lastSet = null;
  updateResult = [{ id: ASSET_ID, brandId: BRAND_ID, label: "x" }];
  ownedBrand = BRAND_ID;
  ownedFails = false;
  current = { id: ASSET_ID, brandId: BRAND_ID, label: "x" };
  assignAssetEvent.mockClear();
  updateEvent.mockClear();
});

describe("PATCH /api/assets/[id]", () => {
  it("saves title, caption and usability on the asset, and files it under the named event", async () => {
    const res = await patch({
      label: "Sunset toast",
      description: "Guests toast at dusk.",
      tags: ["toast", "sunset"],
      usabilityStatus: "usable_marketing",
      usabilityScore: 4,
      eventName: "Bloomingdale's - Activation",
      eventMonth: "2025-11",
    });
    expect(res.status).toBe(200);
    // The event's name and month are not columns of the asset any more: they go through the event.
    expect(lastSet).toEqual({
      label: "Sunset toast",
      description: "Guests toast at dusk.",
      tags: ["toast", "sunset"],
      usabilityStatus: "usable_marketing",
      usabilityScore: 4,
    });
    expect(assignAssetEvent).toHaveBeenCalledWith(ASSET_ID, BRAND_ID, "Bloomingdale's - Activation", "2025-11");
    const body = (await res.json()) as { asset: { viewed: boolean } };
    expect(body.asset.viewed).toBe(true);
  });

  it("lets null clear the usability verdict and take the asset off its event", async () => {
    const res = await patch({ usabilityStatus: null, usabilityScore: null, eventName: null, eventMonth: null });
    expect(res.status).toBe(200);
    expect(lastSet).toEqual({ usabilityStatus: null, usabilityScore: null });
    expect(assignAssetEvent).toHaveBeenCalledWith(ASSET_ID, BRAND_ID, null, null);
  });

  it("a month alone edits the month of the asset's event; an asset without an event changes nothing", async () => {
    current = { id: ASSET_ID, eventId: "55555555-5555-5555-5555-555555555555" };
    expect((await patch({ eventMonth: "2026-03" })).status).toBe(200);
    expect(updateEvent).toHaveBeenCalledWith("55555555-5555-5555-5555-555555555555", BRAND_ID, { month: "2026-03" });
    expect(assignAssetEvent).not.toHaveBeenCalled();
    updateEvent.mockClear();
    current = { id: ASSET_ID, eventId: null };
    expect((await patch({ eventMonth: "2026-03" })).status).toBe(200);
    expect(updateEvent).not.toHaveBeenCalled();
  });

  it("stars and un-stars: picked sets picked_at to now, false clears it", async () => {
    expect((await patch({ picked: true })).status).toBe(200);
    expect(lastSet?.pickedAt).toBeInstanceOf(Date);
    expect((await patch({ picked: false })).status).toBe(200);
    expect(lastSet).toEqual({ pickedAt: null });
    expect((await patch({ picked: "yes" })).status).toBe(400);
  });

  it.each([
    [{ usabilityStatus: "untagged" }],
    [{ usabilityScore: 0 }],
    [{ usabilityScore: 6 }],
    [{ usabilityScore: 3.5 }],
    [{ eventMonth: "2025-13" }],
    [{ eventMonth: "Nov 2025" }],
    [{ eventName: "" }],
    [{ description: "x".repeat(2001) }],
  ])("rejects invalid body %j", async (body) => {
    const res = await patch(body);
    expect(res.status).toBe(400);
    expect(lastSet).toBeNull();
  });

  it("changing an attribute writes ai_json and swaps the matching tag, keeping the event lead and the person's tags", async () => {
    current = { id: ASSET_ID, brandId: BRAND_ID, tags: ["Tarte", "2026-02", "pouring", "wide", "indoor"], aiJson: { v: 1, model: "m", aiTags: ["pouring", "wide", "indoor"], shotType: "wide", setting: "indoor", userTags: ["pouring"] } };
    const res = await patch({ shotType: "close", setting: null });
    expect(res.status).toBe(200);
    expect(lastSet?.tags).toEqual(["Tarte", "2026-02", "pouring", "close"]);
    expect(lastSet?.aiJson).toMatchObject({ shotType: "close", setting: null, editedFields: ["shotType", "setting"], userTags: ["pouring"], aiTags: ["pouring", "wide", "indoor"] });
  });

  it("an attribute change swaps in the tags sent with it, and an asset the AI never described gets a stand-in record", async () => {
    current = { id: ASSET_ID, brandId: BRAND_ID, tags: ["Tarte", "merch"], aiJson: null };
    expect((await patch({ tags: ["Tarte", "merch", "booth"], people: "small_group" })).status).toBe(200);
    expect(lastSet?.tags).toEqual(["Tarte", "merch", "booth", "small group"]);
    expect(lastSet?.aiJson).toMatchObject({ model: "manual", people: "small_group", editedFields: ["people"] });
  });

  it("records tags the person added as theirs, so Tag again keeps them, and forgets ones taken off", async () => {
    current = { id: ASSET_ID, brandId: BRAND_ID, tags: ["Tarte", "pouring", "booth"], aiJson: { v: 1, model: "m", aiTags: ["pouring", "booth"], userTags: ["booth"] } };
    expect((await patch({ tags: ["Tarte", "pouring", "merch"] })).status).toBe(200);
    expect(lastSet?.tags).toEqual(["Tarte", "pouring", "merch"]);
    expect((lastSet?.aiJson as { userTags: string[] }).userTags).toEqual(["merch"]);
  });

  it("sets what it was shot on and the section", async () => {
    expect((await patch({ captureSource: "pro_camera", section: "brand_kit" })).status).toBe(200);
    expect(lastSet).toEqual({ captureSource: "pro_camera", section: "brand_kit" });
    expect((await patch({ captureSource: "unknown" })).status).toBe(200);
    expect(lastSet).toEqual({ captureSource: "unknown" });
  });

  it("skips the section change for a posted asset, a logo or a graphic, and says so", async () => {
    current = { id: ASSET_ID, brandId: BRAND_ID, kind: "video", source: "imported_from_post", section: "events" };
    const res = await patch({ section: "finished_edits", label: "New title" });
    expect(res.status).toBe(200);
    expect(lastSet).toEqual({ label: "New title" });
    expect((await res.json()).skipped).toEqual(["section"]);
    current = { id: ASSET_ID, brandId: BRAND_ID, kind: "logo", source: "uploaded", section: "brand_kit" };
    lastSet = null;
    expect((await (await patch({ section: "events" })).json()).skipped).toEqual(["section"]);
    expect(lastSet).toBeNull();
    current = { id: ASSET_ID, brandId: BRAND_ID, kind: "video", source: "uploaded", section: "events" };
    const ok = await patch({ section: "finished_edits" });
    expect(lastSet).toEqual({ section: "finished_edits" });
    expect((await ok.json()).skipped).toBeUndefined();
  });

  it.each([[{ shotType: "huge" }], [{ people: "two" }], [{ timeOfDay: "noon" }], [{ captureSource: "android" }], [{ section: "misc" }]])("rejects an attribute outside the AI's lists: %j", async (body) => {
    expect((await patch(body)).status).toBe(400);
    expect(lastSet).toBeNull();
  });

  it("rejects an empty patch", async () => {
    const res = await patch({});
    expect(res.status).toBe(400);
  });

  it("refuses an asset the caller does not own, before writing", async () => {
    ownedFails = true;
    await expect(patch({ label: "mine now" })).rejects.toMatchObject({ status: 404 });
    expect(lastSet).toBeNull();
  });
});
