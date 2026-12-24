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
    expect(parseInstagramPayload(payload(event(undefined), { read: { mid: "m1" } }))).toEqual({ events: [], comments: [], mentions: [], stories: [], ignored: 2 });
    expect(parseInstagramPayload({ object: "page", entry: payload(event({ mid: "m" })).entry }).events).toEqual([]);
    expect(parseInstagramPayload({ object: "instagram", entry: [{ id: "178", changes: [] }] }).events).toEqual([]);
    expect(parseInstagramPayload(null).events).toEqual([]);
  });
});

describe("Instagram webhook changes", () => {
  const changed = (...changes: unknown[]) => parseInstagramPayload({ object: "instagram", entry: [{ id: "178", time: 1_700_000_000, changes }] });
  const receivedAt = new Date(1_700_000_000_000);
  const comment = (over: Record<string, unknown> = {}) => ({ field: "comments", value: { id: "c1", text: "nice", from: { id: "900", username: "someone" }, media: { id: "m1", media_product_type: "REELS" }, ...over } });

  it("reads a comment", () => {
    expect(changed(comment()).comments).toEqual([
      { igAccountId: "178", commentId: "c1", mediaId: "m1", mediaProductType: "REELS", parentCommentId: null, fromId: "900", fromUsername: "someone", text: "nice", fromUs: false, receivedAt },
    ]);
  });
  it("reads a reply, and a comment from the account itself", () => {
    expect(changed(comment({ parent_id: "c0" })).comments[0]).toMatchObject({ parentCommentId: "c0" });
    expect(changed(comment({ from: { id: "178", username: "us" } })).comments[0]).toMatchObject({ fromUs: true });
  });
  it("strips NUL and caps long text", () => {
    expect(changed(comment({ text: `a\u0000${"b".repeat(6000)}` })).comments[0]!.text).toBe(`a${"b".repeat(4999)}`);
  });
  it("reads a mention with and without a comment", () => {
    expect(changed({ field: "mentions", value: { media_id: "m1", comment_id: "c1" } }, { field: "mentions", value: { media_id: "m2" } }).mentions).toEqual([
      { igAccountId: "178", mediaId: "m1", commentId: "c1", receivedAt },
      { igAccountId: "178", mediaId: "m2", commentId: null, receivedAt },
    ]);
  });
  it("reads story insights, with null for absent numbers", () => {
    expect(changed({ field: "story_insights", value: { media_id: "s1", impressions: 10, reach: 8, taps_forward: 1, taps_back: 0, exits: 2 } }).stories).toEqual([
      { igAccountId: "178", mediaId: "s1", impressions: 10, reach: 8, tapsForward: 1, tapsBack: 0, exits: 2, replies: null, receivedAt },
    ]);
  });
  it("counts unknown fields and unreadable values as ignored", () => {
    expect(changed({ field: "live_comments", value: {} }, { field: "mentions", value: {} }, comment({ id: "../x" }))).toEqual({ events: [], comments: [], mentions: [], stories: [], ignored: 3 });
  });
  it("reads an entry with both messaging and changes", () => {
    const parsed = parseInstagramPayload({ object: "instagram", entry: [{ id: "178", time: 1_700_000_000, messaging: [event({ mid: "m1", text: "hi" })], changes: [comment()] }] });
    expect([parsed.events.length, parsed.comments.length, parsed.ignored]).toEqual([1, 1, 0]);
  });
});
