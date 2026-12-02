import { describe, expect, it } from "vitest";
import { decideVideoFrames, useModalForTagging } from "../frames-plan";
import { frameTimes, planSheet, scaledHeight, sheetShape, SHEET_COLUMNS, SHEET_FRAME_WIDTH, SHEET_FRAMES } from "../sheet";

describe("frameTimes", () => {
  it("takes the middle of six equal slices, as the importer always did", () => {
    expect(SHEET_FRAMES).toBe(6);
    const t = frameTimes(60, 6);
    expect(t).toHaveLength(6);
    expect(t[0]).toBeCloseTo(5, 6);
    expect(t[5]).toBeCloseTo(55, 6);
    expect(t).toEqual([...t].sort((a, b) => a - b));
  });
  it("can skip the first and last 5% (the browser's choice) and stays inside the clip", () => {
    const t = frameTimes(100, 6, 0.05);
    expect(t[0]).toBeGreaterThan(5);
    expect(t[5]).toBeLessThan(95);
    expect(Math.min(...t)).toBeGreaterThan(5);
    expect(frameTimes(10, 6, 0.05).every((x) => x > 0.5 && x < 9.5)).toBe(true);
  });
  it("never goes past the end, and a tiny or unknown clip gives its first frame", () => {
    expect(Math.max(...frameTimes(1, 6))).toBeLessThanOrEqual(0.9);
    expect(frameTimes(0.1, 6)).toEqual([0]);
    expect(frameTimes(NaN, 6)).toEqual([0]);
  });
});

describe("planSheet", () => {
  const frame = { width: 1080, height: 1920 };
  it("lays six frames 3 across and 2 down at 400 px each, in reading order", () => {
    const p = planSheet(Array(6).fill(frame));
    const h = scaledHeight(1080, 1920);
    expect(SHEET_COLUMNS).toBe(3);
    expect(h).toBe(711);
    expect(p).toMatchObject({ width: 1200, height: 2 * h });
    expect(p.placements.map((x) => [x.left, x.top])).toEqual([[0, 0], [400, 0], [800, 0], [0, h], [400, h], [800, h]]);
    expect(p.placements.every((x) => x.width === SHEET_FRAME_WIDTH && x.height === h)).toBe(true);
  });
  it("handles fewer frames, mixed shapes (rows as tall as the tallest, shorter ones centred) and bad input", () => {
    expect(planSheet([frame, frame])).toMatchObject({ width: 800, height: 711 });
    const mixed = planSheet([{ width: 400, height: 400 }, { width: 400, height: 800 }]);
    expect(mixed.height).toBe(800);
    expect(mixed.placements[0]).toMatchObject({ top: 200, height: 400 });
    expect(planSheet(Array(4).fill({ width: 1920, height: 1080 }))).toMatchObject({ width: 1200, height: 2 * 225 });
    expect(() => planSheet([])).toThrow();
    expect(() => planSheet([{ width: 0, height: 5 }])).toThrow();
  });
});

describe("decideVideoFrames: who makes a video's pictures and tags it", () => {
  const base = { haveSheet: false, onVercel: false, ffmpeg: false, useModal: false, modalConfigured: false };
  it("tags straight away when the browser's sheet is there, whatever else is available", () => {
    expect(decideVideoFrames({ ...base, haveSheet: true, onVercel: true, useModal: true, modalConfigured: true })).toBe("tag_now");
  });
  it("builds the sheet with ffmpeg when there is none and ffmpeg runs here, never on Vercel", () => {
    expect(decideVideoFrames({ ...base, ffmpeg: true })).toBe("ffmpeg");
    expect(decideVideoFrames({ ...base, ffmpeg: true, onVercel: true })).toBe("none");
  });
  it("uses Modal only when it is switched on and configured, and only as the last resort", () => {
    expect(decideVideoFrames({ ...base, useModal: true, modalConfigured: true })).toBe("modal");
    expect(decideVideoFrames({ ...base, useModal: true, modalConfigured: true, ffmpeg: true })).toBe("ffmpeg");
    expect(decideVideoFrames({ ...base, useModal: true })).toBe("none");
    expect(decideVideoFrames({ ...base, modalConfigured: true })).toBe("none");
  });
  it("TAGGING_USE_MODAL: only 1 switches Modal on; the default never calls it", () => {
    expect(useModalForTagging({})).toBe(false);
    expect(useModalForTagging({ TAGGING_USE_MODAL: "0" })).toBe(false);
    expect(useModalForTagging({ TAGGING_USE_MODAL: "true" })).toBe(false);
    expect(useModalForTagging({ TAGGING_USE_MODAL: " 1 " })).toBe(true);
  });
});

describe("sheetShape: how many frames a video gets", () => {
  it("twelve frames in a 4x3 picture for a video longer than 20 seconds, six in 3x2 otherwise", () => {
    expect(sheetShape(21)).toEqual({ frames: 12, columns: 4, cellWidth: 360 });
    expect(sheetShape(95.2)).toMatchObject({ frames: 12, columns: 4 });
    for (const d of [20, 20.4, 19.9, 6, 0, null, undefined, Number.NaN]) expect(sheetShape(d)).toEqual({ frames: 6, columns: 3, cellWidth: 400 });
    // The browser's own rounding (the stored length is whole seconds) gives the same answer as the server's.
    expect(sheetShape(20.6).frames).toBe(12);
  });

  it("twelve frames tile 4 across and 3 down, 1440 px wide, in reading order", () => {
    const shape = sheetShape(60);
    const times = frameTimes(60, shape.frames, 0.05);
    expect(times).toHaveLength(12);
    const plan = planSheet(times.map(() => ({ width: 1080, height: 1920 })), shape.cellWidth, shape.columns);
    expect(plan.width).toBe(1440);
    expect(plan.placements).toHaveLength(12);
    expect(plan.placements[3].left).toBe(3 * 360);
    expect(plan.placements[4]).toMatchObject({ left: 0 });
    expect(plan.placements[4].top).toBeGreaterThan(0);
    expect(plan.height).toBe(3 * scaledHeight(1080, 1920, 360));
  });
});
