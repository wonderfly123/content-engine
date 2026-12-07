/**
 * Captions tied to shots (lib/reels/captions.ts): the one mapping from a line's place in a library video's source to
 * the cut's timeline, used by the preview, the clip editor and the render job. Every clip edit is just a new list of
 * shots, so these cases are the whole of "captions follow the clips".
 */
import { describe, expect, it } from "vitest";
import { captionStyleOf, captionWindows, playOrder, resolveCaptions, sameCaptions, shotsOfClips, windowAt, type CaptionLine, type CaptionShot, type CutCaptions } from "@/lib/reels/captions";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const line = (assetId: string, from: number, to: number, text = "words"): CaptionLine => ({ assetId, from, to, text });
const shot = (assetId: string, at: number, dur: number, speed = 1): CaptionShot => ({ assetId, in: at, dur, speed });
// A talking clip A: "one" at 1-2 s of its source, "two" at 3-4.5 s, "three" at 6-7 s. B is a cutaway with nothing said.
const lines = [line(A, 1, 2, "one"), line(A, 3, 4.5, "two"), line(A, 6, 7, "three")];

describe("captionWindows", () => {
  it("puts each line where its source moment plays: shot start + (source - in) / speed", () => {
    // B 0-2 s of the cut, then A from its second 0.5 for 7 s (2 to 9 s of the cut).
    expect(captionWindows(lines, [shot(B, 0, 2), shot(A, 0.5, 7)])).toEqual([
      { line: 0, from: 2.5, to: 3.5 },
      { line: 1, from: 4.5, to: 6 },
      { line: 2, from: 7.5, to: 8.5 },
    ]);
  });

  it("follows a shot that moved: same lines, new places, nothing stored changes", () => {
    const before = captionWindows(lines, [shot(A, 0, 8), shot(B, 0, 3)]);
    const moved = captionWindows(lines, [shot(B, 0, 3), shot(A, 0, 8)]);
    expect(moved.map((w) => w.from - 3)).toEqual(before.map((w) => w.from));
    expect(moved.map((w) => w.line)).toEqual([0, 1, 2]);
  });

  it("shows a line trimmed through only for the part left, and drops it below 0.3 s", () => {
    // The shot keeps source 3.5 to 6.2: "two" (3-4.5) loses its first half; "three" (6-7) keeps 0.2 s, dropped.
    expect(captionWindows(lines, [shot(A, 3.5, 2.7)])).toEqual([{ line: 1, from: 0, to: 1 }]);
    // 0.3 s left is enough.
    expect(captionWindows(lines, [shot(A, 4.2, 1)])).toEqual([{ line: 1, from: 0, to: 0.3 }]);
  });

  it("splits a line across a split shot: each half shows in its own piece", () => {
    // The A shot 0-8 split at its second 3.7 (cut time 3.7), with B put between the halves.
    const w = captionWindows(lines, [shot(A, 0, 3.7), shot(B, 0, 1), shot(A, 3.7, 4.3)]);
    expect(w).toEqual([
      { line: 0, from: 1, to: 2 },
      { line: 1, from: 3, to: 3.7 },
      { line: 1, from: 4.7, to: 5.5 },
      { line: 2, from: 7, to: 8 },
    ]);
  });

  it("shows the lines of a duplicated shot each time it plays, and two shots of the same asset each their own part", () => {
    expect(captionWindows([lines[0]], [shot(A, 0.5, 2), shot(A, 0.5, 2)])).toEqual([{ line: 0, from: 0.5, to: 1.5 }, { line: 0, from: 2.5, to: 3.5 }]);
    expect(captionWindows(lines, [shot(A, 0, 2.5), shot(A, 5.5, 2)])).toEqual([{ line: 0, from: 1, to: 2 }, { line: 2, from: 3, to: 4 }]);
  });

  it("drops the lines of a deleted shot", () => {
    expect(captionWindows(lines, [shot(B, 0, 4)])).toEqual([]);
    expect(captionWindows(lines, [])).toEqual([]);
  });

  it("scales by speed 1.5 and leaves out shots faster than 2 or slower than 0.5", () => {
    // Source 0-6 at 1.5x: 4 s of cut. "one" 1-2 -> 0.667-1.333; "two" 3-4.5 -> 2-3.
    expect(captionWindows(lines, [shot(A, 0, 6, 1.5)])).toEqual([{ line: 0, from: 0.667, to: 1.333 }, { line: 1, from: 2, to: 3 }]);
    expect(captionWindows(lines, [shot(A, 0, 8, 4)])).toEqual([]);
    expect(captionWindows(lines, [shot(A, 0, 2, 0.4)])).toEqual([]);
    expect(captionWindows(lines, [shot(A, 0, 4, 2)]).length).toBe(2);
    expect(captionWindows(lines, [shot(A, 0, 2, 0.5)])).toEqual([{ line: 0, from: 2, to: 4 }]);
  });

  it("starts each shot where the render does: after the whole frames of the shots before it", () => {
    // 0.51 s at speed 1 is 15 frames (0.5 s), so the A shot starts at 0.5, not 0.51.
    expect(captionWindows([lines[0]], [shot(B, 0, 0.51), shot(A, 1, 1)])).toEqual([{ line: 0, from: 0.5, to: 1.5 }]);
  });

  it("matches asset ids whatever their case, and takes the clip editor's clips", () => {
    expect(captionWindows([line(A.toUpperCase(), 1, 2)], shotsOfClips([{ file: A, in: 0, dur: 3, speed: 1 }]))).toEqual([{ line: 0, from: 1, to: 2 }]);
  });
});

describe("play order and the line at a time", () => {
  it("lists lines as they first play, then the ones no shot plays", () => {
    const w = captionWindows(lines, [shot(A, 5.5, 2), shot(A, 0, 2.5)]);
    expect(playOrder(3, w)).toEqual([{ line: 2, at: 0.5 }, { line: 0, at: 3 }, { line: 1, at: null }]);
    expect(windowAt(w, 0.6)).toEqual({ line: 2, from: 0.5, to: 1.5 });
    expect(windowAt(w, 1.5)).toBe(null);
  });
});

describe("resolveCaptions and the stale-video rule", () => {
  const cut = (over: Partial<CutCaptions> = {}): CutCaptions => ({ lines, on: true, style: { y: 70, size: 6, color: "yellow", width: 88 }, ...over });
  const shots = [shot(A, 0, 8)];

  it("is the lines with words, their windows and the style; null when off, empty or nothing plays", () => {
    expect(resolveCaptions(cut(), shots)).toEqual({ lines: [{ from: 1, to: 2, text: "one" }, { from: 3, to: 4.5, text: "two" }, { from: 6, to: 7, text: "three" }], y: 70, size: 6, color: "yellow", width: 88 });
    expect(resolveCaptions(cut({ on: false }), shots)).toBe(null);
    expect(resolveCaptions(undefined, shots)).toBe(null);
    expect(resolveCaptions(cut(), [shot(B, 0, 8)])).toBe(null);
    // A line the reviewer cleared does not show.
    expect(resolveCaptions(cut({ lines: [{ ...lines[0], text: "  " }, lines[1]] }), shots)?.lines).toEqual([{ from: 3, to: 4.5, text: "two" }]);
  });

  it("differs on any word, window, style or on/off: each means one render", () => {
    const now = resolveCaptions(cut(), shots);
    expect(sameCaptions(now, resolveCaptions(cut(), shots))).toBe(true);
    expect(sameCaptions(null, null)).toBe(true);
    expect(sameCaptions(now, null)).toBe(false);
    expect(sameCaptions(now, resolveCaptions(cut({ on: false }), shots))).toBe(false);
    expect(sameCaptions(now, resolveCaptions(cut({ lines: [{ ...lines[0], text: "One" }, lines[1], lines[2]] }), shots))).toBe(false);
    expect(sameCaptions(now, resolveCaptions(cut(), [shot(A, 0.5, 7.5)]))).toBe(false);
    expect(sameCaptions(now, resolveCaptions(cut({ style: { y: 71, size: 6, color: "yellow", width: 88 } }), shots))).toBe(false);
    expect(sameCaptions(now, resolveCaptions(cut({ style: { y: 70, size: 7, color: "yellow", width: 88 } }), shots))).toBe(false);
    expect(sameCaptions(now, resolveCaptions(cut({ style: { y: 70, size: 6, color: "white", width: 88 } }), shots))).toBe(false);
    expect(sameCaptions(now, resolveCaptions(cut({ style: { y: 70, size: 6, color: "yellow", width: 50 } }), shots))).toBe(false);
    // Captions burned before the width existed were wrapped at 88: the same as 88 now.
    const { width: _w, ...older } = now!;
    expect(sameCaptions(older, now)).toBe(true);
    expect(sameCaptions(older, resolveCaptions(cut({ style: { y: 70, size: 6, color: "yellow", width: 50 } }), shots))).toBe(false);
  });

  it("makes any stored style safe: y 5 to 95, size 3 to 14, a palette colour", () => {
    expect(captionStyleOf({ y: 120, size: 40, color: "#ff0000" })).toEqual({ y: 95, size: 14, color: "yellow", width: 88 });
    expect(captionStyleOf(undefined)).toEqual({ y: 70, size: 6, color: "yellow", width: 88 });
    expect(captionStyleOf({ y: 12.345, size: 2, color: "black" })).toEqual({ y: 12.3, size: 3, color: "black", width: 88 });
    expect(captionStyleOf({ width: 12 }).width).toBe(30);
    expect(captionStyleOf({ width: 120 }).width).toBe(95);
    expect(captionStyleOf({ width: 47.2 }).width).toBe(47);
  });

  it("takes at most 400 windows into one job", () => {
    const many = Array.from({ length: 200 }, (_, i) => line(A, i * 0.4, i * 0.4 + 0.35, `w${i}`));
    const r = resolveCaptions({ lines: many, on: true, style: { y: 70, size: 6, color: "yellow", width: 88 } }, [shot(A, 0, 80), shot(A, 0, 80), shot(A, 0, 20)]);
    expect(r?.lines).toHaveLength(400);
  });
});
