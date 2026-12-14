import { describe, expect, it } from "vitest";
import { planHref, plannedByDay, plannedOnly } from "../plan-lists";
import type { PlanCut } from "@/lib/reels/plan-layout";
import type { CutPlan } from "@/lib/reels/plan";

const plan = (date: string, time: string): CutPlan => ({ date, time, mode: "normal", collaborators: [] }) as unknown as CutPlan;
const cut = (ref: string, stage: string, p?: CutPlan) => ({ ref, title: ref, kind: "video", caption: "", stage, plan: p }) as unknown as PlanCut;

describe("plannedOnly", () => {
  it("keeps Final review cuts with a date, soonest first; scheduled and undated cuts are left out", () => {
    const list = plannedOnly([
      cut("late", "final_review", plan("2027-01-31", "09:00")),
      cut("early", "final_review", plan("2027-01-30", "17:00")),
      cut("none", "final_review"),
      cut("sched", "scheduled", plan("2027-01-30", "11:00")),
    ]);
    expect(list.map((c) => c.ref)).toEqual(["early", "late"]);
  });
});

describe("plannedByDay", () => {
  it("groups by the plan's day, by time", () => {
    const list = plannedOnly([
      cut("b", "final_review", plan("2027-01-30", "17:00")),
      cut("a", "final_review", plan("2027-01-30", "09:00")),
      cut("c", "final_review", plan("2027-01-31", "11:00")),
    ]);
    const days = plannedByDay(list);
    expect([...days.keys()]).toEqual(["2027-01-30", "2027-01-31"]);
    expect(days.get("2027-01-30")!.map((c) => c.ref)).toEqual(["a", "b"]);
  });
});

describe("planHref", () => {
  it("opens the cut on the Plan page with ?cut=", () => {
    expect(planHref("job/abc 1")).toBe("/instagram/plan?cut=job%2Fabc+1");
  });
});
