import { describe, expect, it } from "vitest";
import { laneEdges, laneReadout, pageScrollTarget, tilesPerPage } from "../lane-scroll";

// 5 tiles of 200px with 16px gaps: step 216, visible width 1064.
const step = 216;
const width = 5 * step - 16;

describe("laneReadout", () => {
  it("reads 1–5 at the start", () => {
    expect(laneReadout(0, width, step, 108)).toEqual({ first: 1, last: 5, total: 108 });
  });
  it("follows the scroll position", () => {
    expect(laneReadout(5 * step, width, step, 108)).toEqual({ first: 6, last: 10, total: 108 });
  });
  it("never passes the total", () => {
    expect(laneReadout(103 * step, width, step, 108)).toEqual({ first: 104, last: 108, total: 108 });
  });
  it("handles a short lane and an empty one", () => {
    expect(laneReadout(0, width, step, 3)).toEqual({ first: 1, last: 3, total: 3 });
    expect(laneReadout(0, width, step, 0)).toEqual({ first: 0, last: 0, total: 0 });
  });
});

describe("pageScrollTarget", () => {
  const max = 108 * step - 16 - width;
  it("moves one page of tiles", () => {
    expect(tilesPerPage(width, step)).toBe(5);
    expect(pageScrollTarget(0, width, step, 1, max)).toBe(5 * step);
    expect(pageScrollTarget(5 * step, width, step, -1, max)).toBe(0);
  });
  it("clamps at both ends", () => {
    expect(pageScrollTarget(0, width, step, -1, max)).toBe(0);
    expect(pageScrollTarget(max, width, step, 1, max)).toBe(max);
  });
  it("moves at least one tile on a phone", () => {
    expect(tilesPerPage(100, step)).toBe(1);
  });
});

describe("laneEdges", () => {
  it("reports ends and fit", () => {
    expect(laneEdges(0, 1000, 3000)).toEqual({ canPrev: false, canNext: true, fits: false });
    expect(laneEdges(2000, 1000, 3000)).toEqual({ canPrev: true, canNext: false, fits: false });
    expect(laneEdges(0, 1000, 1000)).toEqual({ canPrev: false, canNext: false, fits: true });
  });
});
