import { describe, expect, it } from "vitest";
import { matcherOutputSchema, sampleTimes, toAutoMatches, type MatcherItem } from "../people-match-results";

const item = (people: MatcherItem["people"]): MatcherItem => ({ id: "a", framesRead: 10, framesFailed: 0, facesSeen: 4, framesWithFaces: 4, people });
const P = "11111111-1111-4111-8111-111111111111";

describe("sampleTimes", () => {
  it("samples once a second by default, never at the very end", () => {
    expect(sampleTimes(4)).toEqual({ interval: 1, times: [0, 1, 2, 3] });
    expect(sampleTimes(3.02).times).toEqual([0, 1, 2]);
  });

  it("spreads samples out on a long clip so there are at most the cap", () => {
    const plan = sampleTimes(600, 1, 180);
    expect(plan.times).toHaveLength(180);
    expect(plan.interval).toBeCloseTo(600 / 180);
  });

  it("takes other rates, and one frame when the duration is unknown", () => {
    expect(sampleTimes(2, 2).times).toEqual([0, 0.5, 1, 1.5]);
    expect(sampleTimes(null)).toEqual({ interval: 1, times: [0] });
    expect(sampleTimes(0.02).times).toEqual([0]);
  });
});

describe("toAutoMatches", () => {
  it("a photo: tagged on a match, suggested on a maybe only", () => {
    const out = toAutoMatches(
      item([
        { personId: P, best: 0.5, matched: true, frames: [{ t: 0, s: 0.5 }], maybeFrames: [] },
        { personId: "b", best: 0.31, matched: false, frames: [], maybeFrames: [{ t: 0, s: 0.31 }] },
      ]),
      { kind: "image" },
    );
    expect(out).toEqual([
      { personId: P, status: "tagged", confidence: 0.5, ranges: null, secondsOnScreen: null },
      { personId: "b", status: "suggested", confidence: 0.31, ranges: null, secondsOnScreen: null },
    ]);
  });

  it("a video: tagged with on-screen ranges", () => {
    const frames = [4, 5, 6, 8, 9].map((t) => ({ t, s: 0.5 }));
    const [m] = toAutoMatches(item([{ personId: P, best: 0.55, matched: true, frames, maybeFrames: [] }]), { kind: "video", interval: 1, durationSec: 9.5 });
    expect(m).toEqual({ personId: P, status: "tagged", confidence: 0.55, ranges: [{ start: 4, end: 9.5 }], secondsOnScreen: 5.5 });
  });

  it("a video with one weak matched frame is only a suggestion, with the close frames as ranges", () => {
    const [m] = toAutoMatches(
      item([{ personId: P, best: 0.38, matched: true, frames: [{ t: 10, s: 0.38 }], maybeFrames: [{ t: 11, s: 0.32 }] }]),
      { kind: "video", interval: 1, durationSec: 30 },
    );
    expect(m).toMatchObject({ status: "suggested", ranges: [{ start: 10, end: 12 }], secondsOnScreen: 2 });
  });
});

describe("matcherOutputSchema", () => {
  it("accepts the matcher's result and refuses anything else", () => {
    const ok = {
      version: 1,
      models: { detector: "d.onnx", recognizer: "r.onnx" },
      thresholds: { match: 0.363, maybe: 0.3, minScore: 0.8 },
      references: [{ personId: P, imagesUsed: 1, errors: [] }],
      items: [item([{ personId: P, best: 0.5, matched: true, frames: [{ t: 0, s: 0.5 }], maybeFrames: [] }])],
    };
    expect(matcherOutputSchema.safeParse(ok).success).toBe(true);
    expect(matcherOutputSchema.safeParse({ ...ok, version: 2 }).success).toBe(false);
    expect(matcherOutputSchema.safeParse({ ...ok, items: [{ id: "x" }] }).success).toBe(false);
  });
});
