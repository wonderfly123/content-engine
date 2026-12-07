import { describe, expect, it } from "vitest";
import { storyProblem } from "@/lib/publishing/story-limits";
import { cutFieldsFor, modeDetails, modeMeta, modeProblem, placementLabel, PLACEMENT_OPTIONS, REEL_MODES } from "@/lib/reels/placement";

describe("where a video goes", () => {
  it("keeps the old modes' meaning and adds two", () => {
    expect([...REEL_MODES].sort()).toEqual(["normal", "reels-only", "story", "trial-auto", "trial-manual"]);
    expect(modeMeta("normal")).toEqual({ trialReel: null });
    expect(modeMeta("trial-manual")).toEqual({ trialReel: "manual" });
    expect(modeMeta("trial-auto")).toEqual({ trialReel: "auto" });
    expect(modeMeta("reels-only")).toEqual({ trialReel: null, reelsOnly: true });
    expect(modeMeta("story")).toEqual({ trialReel: null });
    expect(modeDetails("story").format).toBe("story");
    expect(modeDetails("reels-only")).toEqual({ format: "reel", trial: null, reelsOnly: true });
  });

  it("records the choice on the cut and reads it back in plain words", () => {
    expect(cutFieldsFor("normal")).toEqual({ trial: null, placement: null });
    expect(cutFieldsFor("reels-only")).toEqual({ trial: null, placement: "reels-only" });
    expect(cutFieldsFor("story")).toEqual({ trial: null, placement: "story" });
    expect(cutFieldsFor("trial-auto")).toEqual({ trial: "auto", placement: null });
    expect(placementLabel({})).toBe("Reel on the Reels tab and grid");
    expect(placementLabel({ trial: null, placement: "reels-only" })).toBe("Reel in the Reels tab only");
    expect(placementLabel({ placement: "story" })).toBe("Story");
    expect(placementLabel({ trial: "manual" })).toMatch(/^Trial Reel/);
  });

  it("offers four choices", () => {
    expect(PLACEMENT_OPTIONS.map((o) => o.label)).toEqual(["Reels and grid", "Reels tab only", "Trial Reel", "Story"]);
  });

  it("refuses a Story that is too long, too short or too big, and nothing else", () => {
    expect(storyProblem({ seconds: 60 })).toBeNull();
    expect(storyProblem({ seconds: 20, sizeBytes: 1000 })).toBeNull();
    expect(storyProblem({ seconds: 61.6 })).toMatch(/at most 60 seconds/);
    expect(storyProblem({ seconds: 1 })).toMatch(/at least 3 seconds/);
    expect(storyProblem({ seconds: 20, sizeBytes: 101 * 1024 * 1024 })).toMatch(/100 MB/);
    expect(storyProblem({})).toBeNull();
    expect(modeProblem("story", { seconds: 90 })).toMatch(/Reel/);
    expect(modeProblem("normal", { seconds: 900 })).toBeNull();
    expect(modeProblem(undefined, { seconds: 900 })).toBeNull();
  });
});
