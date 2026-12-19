import { describe, expect, it } from "vitest";
import type { CutPlan } from "../plan";
import {
  addDays, dropPlan, newPlan, stackIndex, dayLanes, hasBlocker, movePlan, nextFreeFeedDay, placeMark, planDays, plannedCuts, planProblems, planWeeks, unplannedCuts, type Planned, type PlanCut,
} from "../plan-layout";

const plan = (over: Partial<CutPlan> = {}): CutPlan => ({ date: "2026-12-10", time: "11:00", mode: "normal", collaborators: [], ...over });
const cut = (ref: string, p: Partial<CutPlan> | null, over: Partial<PlanCut> = {}): PlanCut => ({
  ref, title: ref, kind: "video", caption: "Caption", coverAt: 1, stage: "final_review", ...(p ? { plan: plan(p) } : {}), ...over,
});
const planned = (...cuts: PlanCut[]): Planned[] => plannedCuts(cuts);

describe("plannedCuts / unplannedCuts", () => {
  it("takes Final review cuts with a plan, soonest first; the rest of Final review is the tray", () => {
    const all = [cut("b", { date: "2026-12-11" }), cut("a", { date: "2026-12-10", time: "17:00" }), cut("c", { date: "2026-12-10", time: "09:00" }), cut("d", null), cut("e", {}, { stage: "scheduled" })];
    expect(plannedCuts(all).map((c) => c.ref)).toEqual(["c", "a", "b"]);
    expect(unplannedCuts(all).map((c) => c.ref)).toEqual(["d"]);
  });
});

describe("planDays", () => {
  it("runs from the first planned day to the last, marking weekends and today", () => {
    const days = planDays(planned(cut("a", { date: "2026-12-11" }), cut("b", { date: "2026-12-14" })), "2026-12-12");
    expect(days.map((d) => d.date)).toEqual(["2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"]);
    expect(days.map((d) => d.weekend)).toEqual([false, true, true, false]);
    expect(days.find((d) => d.today)?.date).toBe("2026-12-12");
    expect(planDays([], "2026-12-12")).toEqual([]);
  });
  it("starts at today when the first post is later", () => {
    const days = planDays(planned(cut("a", { date: "2026-12-12" })), "2026-12-11");
    expect(days.map((d) => d.date)).toEqual(["2026-12-11", "2026-12-12"]);
    expect(days[0]?.today).toBe(true);
  });
  it("adds room after the last day, and shows days from today when nothing is planned", () => {
    expect(planDays(planned(cut("a", { date: "2026-12-11" })), "2026-12-09", { after: 2 }).map((d) => d.date)).toEqual(["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
    expect(planDays([], "2026-12-09", { emptyDays: 3 }).map((d) => d.date)).toEqual(["2026-12-09", "2026-12-10", "2026-12-11"]);
  });
  it("keeps the same first day and at least as many days once the first post is planned", () => {
    const empty = planDays([], "2026-12-09", { after: 2, emptyDays: 6 });
    const one = planDays(planned(cut("a", { date: "2026-12-10" })), "2026-12-09", { after: 2, emptyDays: 6 });
    expect(one.map((d) => d.date)).toEqual(empty.map((d) => d.date));
  });
  it("crosses a month and a year", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(planDays(planned(cut("a", { date: "2026-12-30" }), cut("b", { date: "2027-01-02" })), "x")).toHaveLength(4);
  });
});

describe("dayLanes", () => {
  it("puts trials in Trial and everything else in Feed, several a day stacked by time", () => {
    const lanes = dayLanes(planned(cut("g", { time: "09:00" }), cut("r", { mode: "reels-only", time: "11:00" }), cut("t", { mode: "trial-manual", time: "17:00" }), cut("s", { mode: "story", time: "08:00" })));
    const day = lanes.get("2026-12-10")!;
    expect(day.feed.map((c) => c.ref)).toEqual(["s", "g", "r"]);
    expect(day.trial.map((c) => c.ref)).toEqual(["t"]);
  });
});

describe("placeMark", () => {
  it("marks grid, Reels tab, carousel, Story and trial", () => {
    const marks = Object.fromEntries(planned(cut("g", {}), cut("r", { mode: "reels-only" }), cut("t", { mode: "trial-auto" }), cut("s", { mode: "story" })).map((c) => [c.ref, placeMark(c)]));
    expect(marks).toEqual({ g: "grid", r: "reels", t: "trial", s: "story" });
    expect(placeMark(planned(cut("c", {}, { kind: "carousel" }))[0]!)).toBe("carousel");
  });
});

describe("planWeeks", () => {
  it("splits on Mondays and counts feed and trial", () => {
    // 2026-12-12 is a Saturday, 2026-12-14 a Monday.
    const cuts = planned(cut("a", { date: "2026-12-12" }), cut("b", { date: "2026-12-12", mode: "trial-manual" }), cut("c", { date: "2026-12-15" }), cut("d", { date: "2026-12-15", mode: "reels-only" }));
    expect(planWeeks(planDays(cuts, "x"), cuts)).toEqual([
      { date: "2026-12-12", start: 0, span: 2, feed: 1, trial: 1 },
      { date: "2026-12-14", start: 2, span: 2, feed: 2, trial: 0 },
    ]);
  });
});

describe("planProblems", () => {
  const now = new Date("2026-12-09T12:00:00");
  it("finds no caption, no cover and a past date as blockers", () => {
    const [c] = planned(cut("a", { date: "2026-12-08" }, { caption: " ", coverAt: undefined }));
    const p = planProblems(c!, [c!], now);
    expect(p.map((x) => x.code)).toEqual(["no-caption", "no-cover", "past"]);
    expect(hasBlocker(p)).toBe(true);
  });
  it("counts a cover photo from the library as a cover, with no frame", () => {
    const [c] = planned(cut("a", {}, { coverAt: undefined, coverAssetId: "00000000-0000-4000-8000-0000000000f1" }));
    expect(planProblems(c!, [c!], now).map((x) => x.code)).not.toContain("no-cover");
  });
  it("needs no caption or cover for a Story, and no cover for pictures", () => {
    const [s, pic] = planned(cut("s", { mode: "story" }, { caption: "", coverAt: undefined }), cut("p", { time: "12:00" }, { kind: "carousel", coverAt: undefined }));
    expect(planProblems(s!, [s!], now)).toEqual([]);
    expect(planProblems(pic!, [pic!], now)).toEqual([]);
  });
  it("flags collaborators on a trial", () => {
    const [t] = planned(cut("t", { mode: "trial-manual", collaborators: ["a"] }));
    expect(planProblems(t!, [t!], now).map((x) => x.code)).toEqual(["trial-collabs"]);
  });
  it("does not flag several feed posts on one day", () => {
    const all = planned(cut("g", { time: "09:00" }), cut("r", { mode: "reels-only" }), cut("t", { mode: "trial-manual", time: "17:00" }));
    for (const c of all) expect(planProblems(c, all, now)).toEqual([]);
  });
});

describe("movePlan", () => {
  it("keeps the placement in the same lane", () => {
    expect(movePlan(plan({ mode: "reels-only", collaborators: ["a"] }), "2026-12-20", "feed", false)).toEqual({ ok: true, plan: plan({ date: "2026-12-20", mode: "reels-only", collaborators: ["a"] }), droppedCollabs: false });
  });
  it("makes a trial Reel without collaborators when dropped on Trial, and a Reels tab Reel when taken back", () => {
    expect(movePlan(plan({ collaborators: ["a"] }), "2026-12-11", "trial", false)).toEqual({ ok: true, plan: plan({ date: "2026-12-11", mode: "trial-manual" }), droppedCollabs: true });
    expect(movePlan(plan({ mode: "trial-auto" }), "2026-12-11", "feed", false)).toMatchObject({ ok: true, plan: { mode: "reels-only" } });
  });
  it("refuses a picture piece on Trial", () => {
    expect(movePlan(plan(), "2026-12-11", "trial", true)).toMatchObject({ ok: false });
  });
});

describe("nextFreeFeedDay", () => {
  it("skips days that already have a feed post (a trial does not take the day)", () => {
    const cuts = planned(cut("a", { date: "2026-12-10" }), cut("b", { date: "2026-12-11", mode: "trial-manual" }), cut("c", { date: "2026-12-12" }));
    expect(nextFreeFeedDay(cuts, "2026-12-09")).toBe("2026-12-11");
    expect(nextFreeFeedDay([], "2026-12-31")).toBe("2027-01-01");
  });
});

describe("newPlan", () => {
  it("plans a tray cut for the lane it is dropped on", () => {
    expect(newPlan({ kind: "video", collaborators: ["a"] }, "2026-12-21", "feed")).toEqual({ ok: true, plan: { date: "2026-12-21", time: "11:00", mode: "reels-only", collaborators: ["a"] } });
    // Saturday and Sunday feed posts go out at 09:00.
    expect(newPlan({ kind: "video" }, "2026-12-19", "feed")).toMatchObject({ ok: true, plan: { time: "09:00" } });
    expect(newPlan({ kind: "carousel" }, "2026-12-20", "feed")).toMatchObject({ ok: true, plan: { time: "09:00" } });
    expect(newPlan({ kind: "carousel" }, "2026-12-20", "feed")).toMatchObject({ ok: true, plan: { mode: "normal", collaborators: [] } });
    expect(newPlan({ kind: "video", collaborators: ["a"] }, "2026-12-20", "trial")).toEqual({ ok: true, plan: { date: "2026-12-20", time: "17:00", mode: "trial-manual", collaborators: [] } });
    expect(newPlan({ kind: "image" }, "2026-12-20", "trial")).toMatchObject({ ok: false });
  });
});

describe("dropPlan / stackIndex", () => {
  it("plans a strip cut like newPlan and moves a planned cut like movePlan", () => {
    expect(dropPlan({ kind: "video" }, "2026-12-21", "feed")).toMatchObject({ ok: true, plan: { time: "11:00", date: "2026-12-21" } });
    expect(dropPlan({ kind: "video", plan: plan({ time: "13:30" }) }, "2026-12-21", "feed")).toMatchObject({ ok: true, plan: { time: "13:30", date: "2026-12-21" } });
    expect(dropPlan({ kind: "image" }, "2026-12-21", "trial")).toMatchObject({ ok: false });
  });
  it("puts a post among a cell's posts by time, then ref", () => {
    const items = [{ ref: "a", plan: { time: "09:00" } }, { ref: "c", plan: { time: "11:00" } }, { ref: "e", plan: { time: "17:00" } }];
    expect(stackIndex(items, "x", "08:00")).toBe(0);
    expect(stackIndex(items, "x", "11:00")).toBe(2);
    expect(stackIndex(items, "b", "11:00")).toBe(1);
    expect(stackIndex(items, "x", "18:00")).toBe(3);
    expect(stackIndex([], "x", "11:00")).toBe(0);
  });
});
