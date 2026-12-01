import { describe, it, expect } from "vitest";
import { BULK_CONCURRENCY, EMPTY_BULK, addIds, bulkPatch, bulkTouched, rangeIds, runLimited, toggleId } from "@/components/assets/selection";

const ids = ["a", "b", "c", "d", "e"];

describe("range select", () => {
  it("covers the span in either direction", () => {
    expect(rangeIds(ids, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rangeIds(ids, "d", "b")).toEqual(["b", "c", "d"]);
  });
  it("falls back to the one clicked when there is no anchor or the anchor is gone", () => {
    expect(rangeIds(ids, null, "c")).toEqual(["c"]);
    expect(rangeIds(ids, "zz", "c")).toEqual(["c"]);
    expect(rangeIds(ids, "a", "zz")).toEqual([]);
  });
  it("toggles and adds without changing the original", () => {
    const s = new Set(["a"]);
    expect([...toggleId(s, "b")]).toEqual(["a", "b"]);
    expect([...toggleId(s, "a")]).toEqual([]);
    expect([...addIds(s, ["b", "a"])]).toEqual(["a", "b"]);
    expect([...s]).toEqual(["a"]);
  });
});

describe("bulk edit", () => {
  it("sends nothing for an untouched form", () => {
    expect(bulkTouched(EMPTY_BULK)).toBe(false);
    expect(bulkPatch(EMPTY_BULK, ["x"])).toEqual({});
  });
  it("sends only the touched fields", () => {
    const f = { ...EMPTY_BULK, eventName: " Gala ", addTags: ["x"] };
    expect(bulkTouched(f)).toBe(true);
    expect(bulkPatch(f, [])).toEqual({ eventName: "Gala", tags: ["x"] });
  });
  it("adds and removes tags per asset, case-insensitively, without duplicates", () => {
    const f = { ...EMPTY_BULK, addTags: ["toast", "crowd"], removeTags: ["old"] };
    expect(bulkPatch(f, ["crowd", "old", "keep"])).toEqual({ tags: ["crowd", "keep", "toast"] });
  });
  it("sets Shot on and Section on every asset, and \"Leave as is\" sends nothing", () => {
    expect(bulkPatch({ ...EMPTY_BULK, source: "pro_camera", section: "brand_kit" }, ["a"])).toEqual({ captureSource: "pro_camera", section: "brand_kit" });
    expect(bulkPatch({ ...EMPTY_BULK, source: "unknown" }, [])).toEqual({ captureSource: "unknown" });
    expect(bulkTouched({ ...EMPTY_BULK, section: "events" })).toBe(true);
  });
  it("leaves tags out when they would not change", () => {
    expect(bulkPatch({ ...EMPTY_BULK, addTags: ["a"] }, ["a"])).toEqual({});
  });
  it("caps tags at 32", () => {
    const cur = Array.from({ length: 32 }, (_, i) => `t${i}`);
    expect((bulkPatch({ ...EMPTY_BULK, addTags: ["extra"] }, cur).tags as string[]).length).toBe(32);
  });
});

describe("runLimited", () => {
  it("never runs more than the limit at once and keeps order", async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 12 }, (_, i) => i);
    const res = await runLimited(items, BULK_CONCURRENCY, async (i) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 2));
      active--;
      return i % 5 !== 0;
    });
    expect(peak).toBeLessThanOrEqual(BULK_CONCURRENCY);
    expect(res.map((r) => r.item)).toEqual(items);
    expect(res.filter((r) => !r.ok).map((r) => r.item)).toEqual([0, 5, 10]);
  });
  it("counts a throw as a failure and reports progress", async () => {
    const seen: number[] = [];
    const res = await runLimited([1, 2], 4, async (n) => {
      if (n === 2) throw new Error("x");
      return true;
    }, (d) => seen.push(d));
    expect(res.map((r) => r.ok)).toEqual([true, false]);
    expect(seen).toEqual([1, 2]);
  });
});
