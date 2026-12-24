import { describe, expect, it } from "vitest";
import { customRangeLabel, parseFilters, previousRange, resolveRange } from "../filters";

describe("previousRange", () => {
  it("is the same length, ending just before the current window starts", () => {
    const current = { start: new Date("2026-12-08T12:00:00Z"), end: new Date("2026-12-15T12:00:00Z") };
    expect(previousRange(current)).toEqual({ start: new Date("2026-12-01T11:59:59Z"), end: new Date("2026-12-08T11:59:59Z") });
  });

  it("covers the whole days before a custom period", () => {
    const current = resolveRange(parseFilters(new URLSearchParams("range=custom&from=2026-12-15&to=2026-12-21")));
    expect(previousRange(current)).toEqual({ start: new Date("2026-12-08T00:00:00Z"), end: new Date("2026-12-14T23:59:59Z") });
  });
});

describe("customRangeLabel", () => {
  it("names the two days", () => {
    expect(customRangeLabel("2026-12-01", "2026-12-14")).toBe("Dec 1 – Dec 14");
  });
  it("is just Custom without two valid days", () => {
    expect(customRangeLabel(null, "2026-12-14")).toBe("Custom");
    expect(customRangeLabel("x", "y")).toBe("Custom");
  });
});
