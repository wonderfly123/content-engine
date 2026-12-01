import { describe, expect, it } from "vitest";
import { pendingKeys, tagReducer, TAG_POLL_MAX_MS, type TagTracks } from "../tagging-poll";
import { summarise } from "../upload-queue";

const start = (): TagTracks => tagReducer(tagReducer({}, { type: "track", key: "a", assetId: "A", now: 0 }), { type: "track", key: "b", assetId: "B", now: 0 });

describe("tagReducer", () => {
  it("starts a file as pending, once", () => {
    const t = start();
    expect(t.a).toEqual({ assetId: "A", startedAt: 0, state: "pending" });
    expect(tagReducer(t, { type: "track", key: "a", assetId: "A", now: 5 })).toBe(t);
    expect(pendingKeys(t)).toEqual(["a", "b"]);
  });

  it("moves to done, failed or none from the server's status, and keeps waiting on pending", () => {
    let t = start();
    t = tagReducer(t, { type: "result", key: "a", describeStatus: "pending", now: 4000 });
    expect(t.a.state).toBe("pending");
    t = tagReducer(t, { type: "result", key: "a", describeStatus: "done", now: 8000 });
    t = tagReducer(t, { type: "result", key: "b", describeStatus: "failed", now: 8000 });
    expect([t.a.state, t.b.state]).toEqual(["done", "failed"]);
    expect(pendingKeys(t)).toEqual([]);
    expect(tagReducer(start(), { type: "result", key: "a", describeStatus: null, now: 1 }).a.state).toBe("none");
  });

  it("does not change a settled file again, or one it does not know", () => {
    const t = tagReducer(start(), { type: "result", key: "a", describeStatus: "done", now: 1 });
    expect(tagReducer(t, { type: "result", key: "a", describeStatus: "failed", now: 2 })).toBe(t);
    expect(tagReducer(t, { type: "result", key: "zzz", describeStatus: "done", now: 2 })).toBe(t);
  });

  it("gives up on a file still pending after three minutes", () => {
    const t = start();
    expect(tagReducer(t, { type: "expire", now: TAG_POLL_MAX_MS - 1 })).toBe(t);
    const late = tagReducer(t, { type: "expire", now: TAG_POLL_MAX_MS });
    expect([late.a.state, late.b.state]).toEqual(["slow", "slow"]);
    expect(tagReducer(t, { type: "result", key: "a", describeStatus: "pending", now: TAG_POLL_MAX_MS }).a.state).toBe("slow");
  });

  it("untracks and resets", () => {
    expect(Object.keys(tagReducer(start(), { type: "untrack", key: "a" }))).toEqual(["b"]);
    expect(tagReducer(start(), { type: "reset" })).toEqual({});
  });
});

describe("the header count follows the rows", () => {
  const row = (id: string, tagging: "pending" | "done" | "failed" | "none" | "slow") => ({ id, status: "done" as const, size: 1, uploaded: 1, tagging });
  it("counts only files still being tagged", () => {
    expect(summarise([row("a", "pending"), row("b", "pending")]).line).toBe("2 of 2 added · 2 being tagged");
    expect(summarise([row("a", "done"), row("b", "pending")]).line).toBe("2 of 2 added · 1 being tagged");
    expect(summarise([row("a", "done"), row("b", "failed"), row("c", "none"), row("d", "slow")]).line).toBe("4 of 4 added");
  });
});
