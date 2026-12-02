import { describe, expect, it } from "vitest";
import { GRID_SIZE_CLASS, GRID_SIZES, parseGridSize } from "../grid-size";

describe("parseGridSize", () => {
  it("accepts the three sizes", () => {
    for (const s of GRID_SIZES) expect(parseGridSize(s)).toBe(s);
  });
  it("falls back to medium for missing or unknown values", () => {
    for (const v of [null, undefined, "", "huge", "5", "Small"]) expect(parseGridSize(v)).toBe("medium");
  });
});

describe("GRID_SIZE_CLASS", () => {
  it("keeps medium as the original layout", () => {
    expect(GRID_SIZE_CLASS.medium).toBe("grid-cols-2 sm:grid-cols-3 lg:grid-cols-5");
  });
  it("has a class for every size", () => {
    for (const s of GRID_SIZES) expect(GRID_SIZE_CLASS[s]).toMatch(/grid-cols-\d/);
  });
});
