import { describe, expect, it } from "vitest";
import { DEFAULT_HOOK_PLACEMENT, clampHookPos, clampHookSeconds, parseHookPlacement, placementOf, samePlacement } from "../hook-placement";

describe("clampHookSeconds", () => {
  it("snaps to 0.1 s and stays within 0.5 to 10 s", () => {
    expect(clampHookSeconds(3.04, 30)).toBe(3);
    expect(clampHookSeconds(0.1, 30)).toBe(0.5);
    expect(clampHookSeconds(99, 30)).toBe(10);
  });
  it("is never longer than the cut", () => {
    expect(clampHookSeconds(8, 4.2)).toBe(4.2);
  });
  it("falls back to the default for NaN", () => {
    expect(clampHookSeconds(Number.NaN, 30)).toBe(3);
  });
});

describe("clampHookPos", () => {
  it("keeps the centre inside the frame and rounds to 0.1", () => {
    expect(clampHookPos(-5, 200)).toEqual({ x: 10, y: 95 });
    expect(clampHookPos(99, 0)).toEqual({ x: 90, y: 5 });
    expect(clampHookPos(33.33, 20.06)).toEqual({ x: 33.3, y: 20.1 });
  });
});

describe("parseHookPlacement", () => {
  it("accepts and clamps numbers", () => {
    expect(parseHookPlacement({ seconds: 4, x: 120, y: 20 }, 30)).toEqual({ seconds: 4, x: 90, y: 20 });
  });
  it("rejects anything else", () => {
    expect(parseHookPlacement(null, 30)).toBeNull();
    expect(parseHookPlacement({ seconds: "4", x: 50, y: 20 }, 30)).toBeNull();
    expect(parseHookPlacement({ seconds: 4, x: 50 }, 30)).toBeNull();
    expect(parseHookPlacement({ seconds: 4, x: Infinity, y: 20 }, 30)).toBeNull();
  });
});

describe("placementOf and samePlacement", () => {
  it("treats missing stored values as the defaults", () => {
    expect(placementOf({}, 30)).toEqual(DEFAULT_HOOK_PLACEMENT);
    expect(placementOf({ hookSeconds: 5, hookPos: { x: 30, y: 60 } }, 30)).toEqual({ seconds: 5, x: 30, y: 60 });
  });
  it("compares all three numbers", () => {
    expect(samePlacement(DEFAULT_HOOK_PLACEMENT, { ...DEFAULT_HOOK_PLACEMENT })).toBe(true);
    expect(samePlacement(DEFAULT_HOOK_PLACEMENT, { ...DEFAULT_HOOK_PLACEMENT, y: 21 })).toBe(false);
  });
});
