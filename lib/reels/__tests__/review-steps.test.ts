import { describe, expect, it } from "vitest";
import { hookStyleEditable, reviewSteps } from "../review-steps";

describe("review steps", () => {
  it("keeps the opening text and captions steps for a cut without Edit clips", () => {
    expect(reviewSteps({ extras: true, clips: false, captions: true })).toEqual({ voice: 2, hook: 3, captions: 4, caption: 5, textInEditClips: false });
  });

  it("keeps the opening text here and moves the captions into Edit clips for a cut with its clip list", () => {
    expect(reviewSteps({ extras: true, clips: true, captions: true })).toEqual({ voice: 2, hook: 3, captions: 0, caption: 4, textInEditClips: true });
    expect(reviewSteps({ extras: false, clips: true, captions: true })).toEqual({ voice: 0, hook: 0, captions: 0, caption: 2, textInEditClips: true });
  });

  it("says nothing about Edit clips when there is no text to edit there", () => {
    expect(reviewSteps({ extras: false, clips: true, captions: false })).toEqual({ voice: 0, hook: 0, captions: 0, caption: 2, textInEditClips: false });
    expect(reviewSteps({ extras: false, clips: false, captions: false }).caption).toBe(2);
  });
});

describe("opening text size", () => {
  it("changes only on a cloud-rendered cut", () => {
    expect(hookStyleEditable({ local: false, cloudExtras: true })).toBe(true);
    expect(hookStyleEditable({ local: true, cloudExtras: true })).toBe(false);
    expect(hookStyleEditable({ local: true, cloudExtras: false })).toBe(false);
    expect(hookStyleEditable({ local: false, cloudExtras: false })).toBe(false);
  });
});
