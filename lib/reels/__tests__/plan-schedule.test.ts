import { describe, expect, it } from "vitest";
import type { CutPlan } from "../plan";
import { scheduleBody, scheduleSummary, type ScheduleCut } from "../plan-schedule";

const plan = (over: Partial<CutPlan> = {}): CutPlan => ({ date: "2026-12-10", time: "11:00", mode: "normal", collaborators: [], ...over });
const cut = (ref: string, p: Partial<CutPlan> = {}, over: Partial<ScheduleCut> = {}): ScheduleCut => ({
  ref, title: ref, kind: "video", caption: " Caption ", coverAt: 2, stage: "final_review", hookBurned: "On it", plan: plan(p), ...over,
});
const now = new Date("2026-12-09T12:00:00");

describe("scheduleBody", () => {
  it("sends a video like Final review: caption, time, mode, cover, collaborators and the text already on it", () => {
    expect(scheduleBody(cut("a", { collaborators: ["x"], mode: "reels-only" }))).toEqual({
      ref: "a", caption: "Caption", when: new Date("2026-12-10T11:00:00").toISOString(), mode: "reels-only", coverAt: 2, collaborators: ["x"], hook: "On it",
    });
    expect(scheduleBody(cut("t", { mode: "trial-manual" }, { hookBurned: undefined }))).toMatchObject({ mode: "trial-manual", hook: "" });
    expect(scheduleBody(cut("t", { mode: "trial-manual" }))).not.toHaveProperty("collaborators");
  });
  it("sends the plan's people tagged on a video, a picture piece and a Story", () => {
    expect(scheduleBody(cut("a", { userTags: ["t"] }))).toMatchObject({ userTags: ["t"] });
    expect(scheduleBody(cut("p", { userTags: ["t"] }, { kind: "image", coverAt: undefined }))).toMatchObject({ userTags: ["t"] });
    expect(scheduleBody(cut("s", { mode: "story", userTags: ["t"] }))).toMatchObject({ mode: "story", userTags: ["t"] });
    expect(scheduleBody(cut("s", { mode: "story", userTags: ["t"] }, { kind: "image", slideSize: { width: 1080, height: 1920 } }))).toEqual({ ref: "s", caption: "", when: expect.any(String), mode: "story", userTags: ["t"] });
    expect(scheduleBody(cut("n"))).not.toHaveProperty("userTags");
  });
  it("sends a Story without caption or cover, and a picture piece without mode or cover", () => {
    expect(scheduleBody(cut("s", { mode: "story" }))).toEqual({ ref: "s", caption: "", when: expect.any(String), mode: "story", hook: "On it" });
    expect(scheduleBody(cut("p", { collaborators: ["x"] }, { kind: "carousel", coverAt: undefined }))).toEqual({ ref: "p", caption: "Caption", when: expect.any(String), collaborators: ["x"] });
  });
});

describe("scheduleSummary", () => {
  it("skips cuts with blockers and gives the range of what goes", () => {
    const all = [
      cut("late", { date: "2027-01-05" }),
      cut("g", { time: "09:00" }),
      cut("r", { mode: "reels-only" }),
      cut("nocover", { date: "2026-12-12" }, { coverAt: undefined }),
      cut("past", { date: "2026-12-01" }),
    ];
    const s = scheduleSummary(all, now);
    expect(s.ready.map((c) => c.ref)).toEqual(["g", "r", "late"]);
    expect(s.skipped.map((x) => [x.cut.ref, x.problems.map((p) => p.code)])).toEqual([["nocover", ["no-cover"]], ["past", ["past"]]]);
    expect(s.warned).toEqual([]); // several feed posts on one day are fine
    expect(s.range).toEqual({ first: "2026-12-10", last: "2027-01-05" });
    expect(scheduleSummary([], now).range).toBeNull();
  });
});
