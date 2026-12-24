import { describe, expect, it } from "vitest";
import { parseInstagramPayload } from "../parse";

const event = (message: Record<string, unknown> | undefined, sender = "900", recipient = "178") => ({ sender: { id: sender }, recipient: { id: recipient }, timestamp: 1_700_000_000_000, ...(message ? { message } : {}) });
const payload = (...messaging: unknown[]) => ({ object: "instagram", entry: [{ id: "178", time: 1, messaging }] });

describe("Instagram webhook payload", () => {
  it("reads an inbound message", () => {
    expect(parseInstagramPayload(payload(event({ mid: "m1", text: "hi" }))).events).toEqual([
      { igAccountId: "178", participantId: "900", mid: "m1", fromUs: false, text: "hi", attachmentTypes: [], deleted: false, sentAt: new Date(1_700_000_000_000) },
    ]);
  });
  it("marks an echo, or anything sent by the account, as ours with the recipient as the other person", () => {
    const [echo] = parseInstagramPayload(payload(event({ mid: "m2", is_echo: true }, "178", "900"))).events;
    expect(echo).toMatchObject({ fromUs: true, participantId: "900" });
    const [own] = parseInstagramPayload(payload(event({ mid: "m3" }, "178", "900"))).events;
    expect(own).toMatchObject({ fromUs: true, participantId: "900" });
  });
  it("reads a deletion", () => {
    expect(parseInstagramPayload(payload(event({ mid: "m1", is_deleted: true }))).events[0]).toMatchObject({ mid: "m1", deleted: true });
  });
  it("keeps only attachment types", () => {
    const [e] = parseInstagramPayload(payload(event({ mid: "m4", attachments: [{ type: "image", payload: { url: "https://x" } }, { type: "story_mention" }, {}] }))).events;
    expect(e!.attachmentTypes).toEqual(["image", "story_mention"]);
    expect(JSON.stringify(e)).not.toContain("https://x");
  });
  it("ignores events that are not messages, other objects and entries without messaging", () => {
    expect(parseInstagramPayload(payload(event(undefined), { read: { mid: "m1" } }))).toEqual({ events: [], ignored: 2 });
    expect(parseInstagramPayload({ object: "page", entry: payload(event({ mid: "m" })).entry }).events).toEqual([]);
    expect(parseInstagramPayload({ object: "instagram", entry: [{ id: "178", changes: [] }] }).events).toEqual([]);
    expect(parseInstagramPayload(null).events).toEqual([]);
  });
});
