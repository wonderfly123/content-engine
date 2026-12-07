import { describe, expect, it } from "vitest";
import { applySlideOrder, isPermutation, moveItem, NO_SLIDE_ORDER_ON_SCHEDULED, postedKey } from "../slide-order";
import type { UploadedCut } from "../stores/types";

const slide = (n: number) => ({ file: `slide-0${n}.jpg`, key: `k/${n}`, sizeBytes: 1, mediaId: `m${n}`, width: 1, height: 1 });
const cut = (over: Partial<UploadedCut> = {}): UploadedCut => ({ id: "c", kind: "carousel", title: "t", seconds: 0, mode: "music", stage: "cut_review", preview: "k/1", final: "k/1", hook: "", hookBurned: "", caption: "", coverAt: 0, updatedAt: "", slides: [1, 2, 3].map(slide), thumb: { key: "k/thumb", mediaId: "mt" }, ...over }) as UploadedCut;

describe("isPermutation", () => {
  it("takes the same names in any order, and nothing else", () => {
    expect(isPermutation(["a", "b", "c"], ["c", "a", "b"])).toBe(true);
    expect(isPermutation(["a", "b"], ["a"])).toBe(false);
    expect(isPermutation(["a", "b"], ["a", "a"])).toBe(false);
    expect(isPermutation(["a", "b"], ["a", "x"])).toBe(false);
  });
});

describe("moveItem", () => {
  it("moves one item and clamps the target", () => {
    expect(moveItem(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveItem(["a", "b", "c"], 1, 9)).toEqual(["a", "c", "b"]);
    expect(moveItem(["a", "b", "c"], 5, 0)).toEqual(["a", "b", "c"]);
  });
});

describe("applySlideOrder", () => {
  it("reorders and points the cover fields and the list picture at the new first slide", () => {
    const c = cut();
    applySlideOrder(c, ["slide-02.jpg", "slide-03.jpg", "slide-01.jpg"]);
    expect(c.slides?.map((s) => s.file)).toEqual(["slide-02.jpg", "slide-03.jpg", "slide-01.jpg"]);
    expect(c).toMatchObject({ preview: "k/2", final: "k/2", mediaId: "m2", thumb: { key: "k/2", mediaId: null } });
  });
  it("a slide's copy with its text moves with it, and the cover and list picture use the copy", () => {
    const text = { text: "Hi", x: 50, y: 15, size: 7, width: 88, color: "white" };
    const c = cut({ slides: [slide(1), { ...slide(2), burned: { key: "k/2-text", sizeBytes: 2, mediaId: "m2t", text } }, slide(3)], slideText: { "slide-02.jpg": text } });
    applySlideOrder(c, ["slide-02.jpg", "slide-01.jpg", "slide-03.jpg"]);
    expect(c.slides?.[0].burned?.key).toBe("k/2-text");
    expect(c.slideText).toEqual({ "slide-02.jpg": text });
    expect(c).toMatchObject({ preview: "k/2-text", final: "k/2-text", mediaId: "m2t", thumb: { key: "k/2-text", mediaId: null } });
    expect(postedKey(c.slides![1])).toBe("k/1");
  });
  it("refuses a scheduled cut, a bad order and a single picture", () => {
    expect(() => applySlideOrder(cut({ stage: "scheduled" }), ["slide-02.jpg", "slide-01.jpg", "slide-03.jpg"])).toThrow(NO_SLIDE_ORDER_ON_SCHEDULED);
    expect(() => applySlideOrder(cut(), ["slide-02.jpg", "slide-01.jpg"])).toThrow();
    expect(() => applySlideOrder(cut({ kind: "image", slides: [slide(1)] }), ["slide-01.jpg"])).toThrow();
  });
});
