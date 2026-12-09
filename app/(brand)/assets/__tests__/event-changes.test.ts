import { describe, it, expect } from "vitest";
import { eventChanges, type AssetEvent } from "@/components/assets/event-types";

const event: AssetEvent = { id: "e1", name: "Gala", eventDate: null, month: "2025-11", client: null, eventType: "wedding", usageRights: null, notes: null, instagramHandles: [], assetCount: 3 };
const same = { name: "Gala", eventDate: "", month: "2025-11", client: "", eventType: "wedding", usageRights: "", notes: "" };

describe("eventChanges", () => {
  it("is empty when nothing changed, nulls counting as blank", () => {
    expect(eventChanges(event, same)).toEqual({});
  });

  it("sends only what changed, and null for a cleared fact", () => {
    expect(eventChanges(event, { ...same, name: " Gala 2 ", client: "Acme", usageRights: "public", eventType: "", month: "" })).toEqual({
      name: "Gala 2",
      client: "Acme",
      usageRights: "public",
      eventType: null,
      month: null,
    });
  });

  it("keeps a blank name as an empty string so the caller can refuse it", () => {
    expect(eventChanges(event, { ...same, name: "  " })).toEqual({ name: "" });
  });
});
