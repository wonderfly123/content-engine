/** The contact sheets of a cloud preview: one sheet per 5 shots (a row per shot, five frames), plus the moments sheet. */
import { describe, expect, it } from "vitest";
import { cutSeconds, MAX_REPORT_SHOTS, MAX_SHEET_FRAMES, planReport, shotWindows } from "../report-sheets";

const shot = (dur: number, speed = 1) => ({ dur, speed });

describe("shotWindows", () => {
  it("lays shots out by their frame counts, as the render does", () => {
    expect(shotWindows([shot(3), shot(6, 2), shot(0.01)])).toEqual([{ from: 0, to: 3 }, { from: 3, to: 6 }, { from: 6, to: 6 + 1 / 30 }]);
    expect(cutSeconds([shot(3), shot(6, 2)])).toBe(6);
    expect(cutSeconds([])).toBe(0);
  });
});

describe("planReport", () => {
  it("makes a row per shot with frames at 10, 30, 50, 70 and 90 percent, five columns", () => {
    const plan = planReport([shot(3), shot(6, 2)])!;
    const first = plan.sheets[0];
    expect(first).toMatchObject({ index: 1, kind: "shots", columns: 5 });
    expect(first.times).toEqual([0.3, 0.9, 1.5, 2.1, 2.7, 3.3, 3.9, 4.5, 5.1, 5.7]);
    expect(first.tiles[0].label).toBe("shot 1 at 10%");
    expect(first.tiles[9].label).toBe("shot 2 at 90%");
    expect(first.description).toContain("Shots 1 to 2");
    expect(first.description).toContain("row 2 = shot 2, 3s to 6s");
  });

  it("starts a new sheet every 5 shots and ends with the moments sheet", () => {
    const plan = planReport(Array.from({ length: 12 }, () => shot(2)))!;
    expect(plan.sheets.map((s) => [s.index, s.kind, s.times.length])).toEqual([[1, "shots", 25], [2, "shots", 25], [3, "shots", 10], [4, "moments", 3]]);
    expect(plan.sheets[2].description).toContain("Shots 11 to 12");
  });

  it("puts 1.0, 2.5 and 4.0 s, the cover and the middle of each caption on the moments sheet", () => {
    const plan = planReport([shot(3), shot(6, 2)], [{ from: 0.5, to: 2.5, text: "Hello there" }], 5.5)!;
    const moments = plan.sheets[plan.sheets.length - 1];
    expect(moments).toMatchObject({ kind: "moments", columns: 5 });
    expect(moments.times).toEqual([1, 2.5, 4, 5.5, 1.5]);
    expect(moments.description).toContain('4 = cover frame (cover_at 5.5s) at 5.5s');
    expect(moments.description).toContain('middle of caption "Hello there"');
  });

  it("leaves out moments past the end and never asks for a frame at or past the last one", () => {
    const plan = planReport([shot(2)], [], 1.99)!;
    const moments = plan.sheets[1];
    expect(moments.times).toEqual([1, 1.983]); // kept half a frame inside the cut
    expect(Math.max(...plan.sheets.flatMap((s) => s.times))).toBeLessThan(2);
  });

  it("keeps a sheet to 30 frames by thinning the caption lines evenly", () => {
    const lines = Array.from({ length: 80 }, (_, i) => ({ from: i * 0.5, to: i * 0.5 + 0.4, text: `line ${i}` }));
    const plan = planReport([shot(60)], lines, 10)!;
    const moments = plan.sheets[plan.sheets.length - 1];
    expect(moments.times).toHaveLength(MAX_SHEET_FRAMES);
    expect(moments.tiles[4].label).toContain('caption "line 0"');
    expect(moments.tiles[moments.tiles.length - 1].label).toContain('caption "line 79"');
  });

  it("gives no report for a cut with too many shots (a job holds 20 sheets)", () => {
    expect(planReport(Array.from({ length: MAX_REPORT_SHOTS }, () => shot(1)))!.sheets).toHaveLength(20);
    expect(planReport(Array.from({ length: MAX_REPORT_SHOTS + 1 }, () => shot(1)))).toBeNull();
    expect(planReport([])).toBeNull();
  });
});
