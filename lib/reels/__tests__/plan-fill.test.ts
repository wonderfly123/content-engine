import { describe, expect, it } from "vitest";
import type { CutPlan } from "../plan";
import { fillPlan, type FillCut } from "../plan-fill";
import { plannedCuts, type PlanCut } from "../plan-layout";

const video = (ref: string, over: Partial<FillCut> = {}): FillCut => ({ ref, kind: "video", collaborators: [], ...over });
const picture = (ref: string): FillCut => video(ref, { kind: "carousel" });
const plan = (over: Partial<CutPlan> = {}): CutPlan => ({ date: "2026-12-19", time: "11:00", mode: "reels-only", collaborators: [], ...over });
const existing = (ref: string, p: Partial<CutPlan>) =>
  plannedCuts([{ ref, title: ref, kind: "video", caption: "c", coverAt: 1, stage: "final_review", plan: plan(p) } satisfies PlanCut]);

// Midday on 2026-12-18 (a Friday), local time: every slot from 2026-12-19 on is in the future.
const NOW = new Date("2026-12-18T12:00:00");
const run = (cuts: FillCut[], planned: ReturnType<typeof existing>, opts: { start: string; feedPerDay: number; trialPerDay: number }, now = NOW) => {
  const r = fillPlan(cuts, planned, opts, now);
  if (!r.ok) throw new Error(r.problem);
  return r;
};
const slots = (r: ReturnType<typeof run>) => r.placed.map((p) => `${p.ref} ${p.plan.date} ${p.plan.time} ${p.plan.mode}`);

describe("fillPlan", () => {
  it("puts one feed post a day, in the order given, at the usual time (Saturday 09:00, weekdays 11:00)", () => {
    const r = run([video("a"), video("b"), video("c")], [], { start: "2026-12-19", feedPerDay: 1, trialPerDay: 0 });
    expect(slots(r)).toEqual(["a 2026-12-19 09:00 reels-only", "b 2026-12-20 09:00 reels-only", "c 2026-12-21 11:00 reels-only"]);
    expect(r.first).toBe("2026-12-19");
    expect(r.last).toBe("2026-12-21");
    expect(r.left).toEqual([]);
  });

  it("uses the second and third feed times on days with several posts", () => {
    const r = run([video("a"), video("b"), video("c"), video("d")], [], { start: "2026-12-21", feedPerDay: 3, trialPerDay: 0 });
    expect(slots(r)).toEqual(["a 2026-12-21 11:00 reels-only", "b 2026-12-21 14:00 reels-only", "c 2026-12-21 19:00 reels-only", "d 2026-12-22 11:00 reels-only"]);
  });

  it("fills the feed slots, then the trial slots, from the front of the queue", () => {
    const r = run([video("a"), video("b"), video("c"), video("d"), video("e")], [], { start: "2026-12-21", feedPerDay: 1, trialPerDay: 2 });
    expect(slots(r)).toEqual([
      "a 2026-12-21 11:00 reels-only",
      "b 2026-12-21 17:00 trial-manual",
      "c 2026-12-21 20:00 trial-manual",
      "d 2026-12-22 11:00 reels-only",
      "e 2026-12-22 17:00 trial-manual",
    ]);
  });

  it("gives the third trial slot its own time", () => {
    const r = run([video("a"), video("b"), video("c"), video("d")], [], { start: "2026-12-21", feedPerDay: 1, trialPerDay: 3 });
    expect(r.placed.map((p) => p.plan.time)).toEqual(["11:00", "17:00", "20:00", "12:30"]);
  });

  it("never makes a picture post a trial: a trial slot takes the next video and the picture waits for a feed slot", () => {
    const r = run([picture("p1"), video("v1"), picture("p2"), video("v2")], [], { start: "2026-12-21", feedPerDay: 1, trialPerDay: 1 });
    // Day 1: feed takes p1, then the trial slot takes the first video (v1). Day 2: feed takes the waiting p2, trial takes v2.
    expect(slots(r)).toEqual([
      "p1 2026-12-21 11:00 normal",
      "v1 2026-12-21 17:00 trial-manual",
      "p2 2026-12-22 11:00 normal",
      "v2 2026-12-22 17:00 trial-manual",
    ]);
  });

  it("leaves a trial slot empty when only pictures are left, and does not loop forever", () => {
    const r = run([picture("p1"), picture("p2")], [], { start: "2026-12-21", feedPerDay: 1, trialPerDay: 2 });
    expect(slots(r)).toEqual(["p1 2026-12-21 11:00 normal", "p2 2026-12-22 11:00 normal"]);
  });

  it("fills the gaps around posts already planned and never goes over the per-day numbers", () => {
    const planned = [
      ...existing("x", { date: "2026-12-21", time: "11:00" }),
      ...existing("y", { date: "2026-12-22", time: "11:00" }),
      ...existing("z", { date: "2026-12-22", time: "17:00", mode: "trial-manual" }),
    ];
    const r = run([video("a"), video("b"), video("c")], planned, { start: "2026-12-21", feedPerDay: 2, trialPerDay: 1 });
    expect(slots(r)).toEqual([
      "a 2026-12-21 14:00 reels-only", // the second feed time: one feed post is already there
      "b 2026-12-21 17:00 trial-manual",
      "c 2026-12-22 14:00 reels-only", // trial slot of the 22nd is taken by z
    ]);
  });

  it("does not count a Story as a feed post", () => {
    const planned = existing("s", { date: "2026-12-21", time: "11:00", mode: "story" });
    const r = run([video("a")], planned, { start: "2026-12-21", feedPerDay: 1, trialPerDay: 0 });
    expect(slots(r)).toEqual(["a 2026-12-21 11:00 reels-only"]);
  });

  it("skips a slot less than a minute ahead and one already past", () => {
    const now = new Date("2026-12-21T11:30:00");
    const r = run([video("a"), video("b")], [], { start: "2026-12-21", feedPerDay: 2, trialPerDay: 0 }, now);
    // 11:00 is past, so the first cut takes the 14:00 slot; the second goes to the next day.
    expect(slots(r)).toEqual(["a 2026-12-21 14:00 reels-only", "b 2026-12-22 11:00 reels-only"]);
  });

  it("carries the collaborators and tags chosen in Final review, and a picture goes on the grid", () => {
    const r = run([video("a", { collaborators: ["one", "two"], userTags: ["tagged"] }), picture("p")], [], { start: "2026-12-21", feedPerDay: 2, trialPerDay: 0 });
    expect(r.placed[0]!.plan).toMatchObject({ collaborators: ["one", "two"], userTags: ["tagged"] });
    expect(r.placed[1]!.plan.mode).toBe("normal");
  });

  it("places nothing for an empty queue", () => {
    const r = run([], [], { start: "2026-12-21", feedPerDay: 1, trialPerDay: 0 });
    expect(r.placed).toEqual([]);
    expect(r.first).toBeNull();
  });

  it("explains bad input in a sentence", () => {
    const bad = (opts: { start: string; feedPerDay: number; trialPerDay: number }) => fillPlan([video("a")], [], opts, NOW);
    expect(bad({ start: "2026-02-30", feedPerDay: 1, trialPerDay: 0 })).toEqual({ ok: false, problem: expect.stringMatching(/start date/i) });
    expect(bad({ start: "2026-12-21", feedPerDay: 0, trialPerDay: 0 })).toEqual({ ok: false, problem: expect.stringMatching(/feed posts per day/i) });
    expect(bad({ start: "2026-12-21", feedPerDay: 4, trialPerDay: 0 })).toEqual({ ok: false, problem: expect.stringMatching(/feed posts per day/i) });
    expect(bad({ start: "2026-12-21", feedPerDay: 1, trialPerDay: 1.5 })).toEqual({ ok: false, problem: expect.stringMatching(/trial reels per day/i) });
    expect(bad({ start: "2026-12-21", feedPerDay: 1, trialPerDay: 4 })).toEqual({ ok: false, problem: expect.stringMatching(/trial reels per day/i) });
  });

  it("stops when the calendar is full and says what was left out", () => {
    // Every day for the next two years already has a feed post: nothing can be placed, and it still ends.
    const planned = Array.from({ length: 800 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 11, 21 + i)).toISOString().slice(0, 10);
      return existing(`e${i}`, { date: d, time: "11:00" })[0]!;
    });
    const r = run([video("a")], planned, { start: "2026-12-21", feedPerDay: 1, trialPerDay: 0 });
    expect(r.placed).toEqual([]);
    expect(r.left).toEqual([{ ref: "a", reason: expect.stringMatching(/room/i) }]);
  });
});
