import { describe, expect, it } from "vitest";
import { describeRanges, formatClock, parseRanges, rangesFromHits, type FrameHit } from "../people-ranges";

const hits = (ts: number[], s = 0.5): FrameHit[] => ts.map((t) => ({ t, s }));
const opts = { interval: 1, loneMin: 0.45 };

describe("rangesFromHits", () => {
  it("joins consecutive samples into one range ending one interval after the last", () => {
    expect(rangesFromHits(hits([4, 5, 6, 7]), opts)).toEqual({ ranges: [{ start: 4, end: 8 }], seconds: 4 });
  });

  it("does not split a run on one missed sample, but does on two", () => {
    expect(rangesFromHits(hits([1, 2, 4, 5]), opts).ranges).toEqual([{ start: 1, end: 6 }]);
    expect(rangesFromHits(hits([1, 2, 5, 6]), opts).ranges).toEqual([{ start: 1, end: 3 }, { start: 5, end: 7 }]);
    expect(rangesFromHits(hits([1, 2, 4, 5]), { ...opts, maxMissed: 0 }).ranges).toEqual([{ start: 1, end: 3 }, { start: 4, end: 6 }]);
  });

  it("keeps a lone single-sample hit only above the stricter similarity", () => {
    expect(rangesFromHits([{ t: 10, s: 0.4 }], opts)).toEqual({ ranges: [], seconds: 0 });
    expect(rangesFromHits([{ t: 10, s: 0.5 }], opts).ranges).toEqual([{ start: 10, end: 11 }]);
    // Two weak samples together are kept: the run is the evidence.
    expect(rangesFromHits([{ t: 10, s: 0.37 }, { t: 11, s: 0.38 }], opts).ranges).toEqual([{ start: 10, end: 12 }]);
  });

  it("clamps to the clip's duration and drops samples past it", () => {
    expect(rangesFromHits(hits([8, 9]), { ...opts, duration: 9.5 })).toEqual({ ranges: [{ start: 8, end: 9.5 }], seconds: 1.5 });
    expect(rangesFromHits(hits([8, 9, 12]), { ...opts, duration: 9.5 }).ranges).toEqual([{ start: 8, end: 9.5 }]);
  });

  it("works at other sampling intervals, unsorted and with duplicate times", () => {
    const out = rangesFromHits([{ t: 3, s: 0.5 }, { t: 0, s: 0.5 }, { t: 1.5, s: 0.4 }, { t: 1.5, s: 0.6 }, { t: 9, s: 0.5 }, { t: 10.5, s: 0.5 }], { interval: 1.5, loneMin: 0.45 });
    expect(out).toEqual({ ranges: [{ start: 0, end: 4.5 }, { start: 9, end: 12 }], seconds: 7.5 });
  });

  it("ignores bad times and refuses a bad interval", () => {
    expect(rangesFromHits([{ t: -1, s: 0.9 }, { t: Number.NaN, s: 0.9 }], opts).ranges).toEqual([]);
    expect(() => rangesFromHits([], { interval: 0, loneMin: 0.5 })).toThrow();
  });
});

describe("formatting", () => {
  it("formats clock times", () => {
    expect([formatClock(4.2), formatClock(75), formatClock(3725)]).toEqual(["0:04", "1:15", "1:02:05"]);
  });

  it("describes the first ranges and how many more", () => {
    expect(describeRanges([{ start: 4, end: 11 }, { start: 20, end: 31 }])).toBe("on screen 0:04 to 0:11, 0:20 to 0:31");
    expect(describeRanges([{ start: 4, end: 11 }, { start: 20, end: 31 }, { start: 40, end: 41 }, { start: 50, end: 52 }])).toBe("on screen 0:04 to 0:11, 0:20 to 0:31 +2 more");
    expect(describeRanges([])).toBeNull();
    expect(describeRanges(null)).toBeNull();
  });

  it("reads ranges back from the database, dropping anything malformed", () => {
    expect(parseRanges([{ start: 5, end: 6 }, { start: 1, end: 2 }, { start: 3, end: 3 }, null, "x", { start: "1", end: 2 }])).toEqual([{ start: 1, end: 2 }, { start: 5, end: 6 }]);
    expect(parseRanges(null)).toEqual([]);
  });
});
