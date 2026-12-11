import { describe, expect, it } from "vitest";
import { checkPlan, finalReviewStart, isPlanDate, isPlanTime, PLAN_SEASONS, planInstant, SEASON_LABELS } from "../plan";
import { parsePlanFile, planFromRow, type PlanFileRow } from "../load-plan";

const base = { date: "2026-12-10", time: "11:00", mode: "normal" as const, collaborators: [] };

describe("checkPlan", () => {
  it("keeps a valid plan, cleaning collaborators and dropping an empty note", () => {
    const r = checkPlan({ ...base, collaborators: ["@Bloomingdales", "bloomingdales", " nokidhungry "], season: "xmas", note: "  " }, false);
    expect(r).toEqual({ ok: true, plan: { ...base, collaborators: ["bloomingdales", "nokidhungry"], season: "xmas" } });
  });
  it("refuses a bad date, time or mode", () => {
    expect(checkPlan({ ...base, date: "2026-02-30" }, false)).toMatchObject({ ok: false, problem: "date must be YYYY-MM-DD" });
    expect(checkPlan({ ...base, time: "24:00" }, false)).toMatchObject({ ok: false, problem: "time must be HH:MM" });
    expect(checkPlan({ ...base, mode: "everywhere" }, false).ok).toBe(false);
    expect(checkPlan({ ...base, extra: 1 }, false).ok).toBe(false);
  });
  it("allows at most 3 collaborators and none on a trial or a Story", () => {
    expect(checkPlan({ ...base, collaborators: ["a", "b", "c", "d"] }, false)).toMatchObject({ ok: false });
    expect(checkPlan({ ...base, mode: "trial-manual", collaborators: ["a"] }, false)).toMatchObject({ ok: false, problem: expect.stringContaining("trial Reel") });
    expect(checkPlan({ ...base, mode: "trial-auto", collaborators: ["a"] }, false).ok).toBe(false);
    expect(checkPlan({ ...base, mode: "story", collaborators: ["a"] }, false)).toMatchObject({ ok: false, problem: expect.stringContaining("Story") });
    expect(checkPlan({ ...base, mode: "trial-manual" }, false).ok).toBe(true);
  });
  it("keeps a picture piece on the grid, with collaborators allowed", () => {
    expect(checkPlan({ ...base, mode: "reels-only" }, true)).toMatchObject({ ok: false });
    expect(checkPlan({ ...base, collaborators: ["a"] }, true)).toMatchObject({ ok: true, plan: { collaborators: ["a"] } });
  });
  it("reads dates and times strictly", () => {
    expect(isPlanDate("2027-01-31")).toBe(true);
    expect(isPlanDate("2027-1-31")).toBe(false);
    expect(isPlanTime("09:05")).toBe(true);
    expect(isPlanTime("9:05")).toBe(false);
    expect(planInstant({ date: "2026-12-10", time: "09:30" }).getHours()).toBe(9);
  });
});

describe("load-plan rows", () => {
  const row = (over: Partial<PlanFileRow>): PlanFileRow => ({ date: "2026-12-10", time: "11:00", id: "x", title: "T", place: "G", season: "xmas", tags: [], note: "", ...over });
  it("maps each place letter to where it goes", () => {
    expect(planFromRow(row({ place: "G" }), undefined)).toMatchObject({ ok: true, plan: { mode: "normal" } });
    expect(planFromRow(row({ place: "R" }), "video")).toMatchObject({ ok: true, plan: { mode: "reels-only" } });
    expect(planFromRow(row({ place: "T" }), "video")).toMatchObject({ ok: true, plan: { mode: "trial-manual" } });
    expect(planFromRow(row({ place: "C" }), "carousel")).toMatchObject({ ok: true, plan: { mode: "normal" } });
    expect(planFromRow(row({ place: "G" }), "image")).toMatchObject({ ok: true, plan: { mode: "normal" } });
  });
  it("turns tags into collaborators and keeps season and note", () => {
    const r = planFromRow(row({ tags: ["jordanmillhausen", "bloomingdales"], note: "Opens the run." }), "video");
    expect(r).toEqual({ ok: true, plan: { date: "2026-12-10", time: "11:00", mode: "normal", collaborators: ["jordanmillhausen", "bloomingdales"], season: "xmas", note: "Opens the run." } });
  });
  it("reports rows it cannot use instead of guessing", () => {
    expect(planFromRow(row({ place: "X" }), "video")).toMatchObject({ ok: false, problem: expect.stringContaining("G, C, R or T") });
    expect(planFromRow(row({ place: "C" }), "video")).toMatchObject({ ok: false, problem: expect.stringContaining("video") });
    expect(planFromRow(row({ place: "T" }), "carousel")).toMatchObject({ ok: false });
    expect(planFromRow(row({ place: "T", tags: ["a"] }), "video")).toMatchObject({ ok: false });
    expect(planFromRow(row({ season: "spring" }), "video")).toMatchObject({ ok: false, problem: expect.stringContaining("season") });
  });
  it("reads the file's rows and ignores other keys", () => {
    expect(parsePlanFile({ rows: [row({})], hold: [], skip: [] })).toHaveLength(1);
    expect(() => parsePlanFile({ items: [] })).toThrow(/rows/);
  });
});

describe("finalReviewStart", () => {
  const later = "2026-12-10T09:00";
  it("starts a planned cut from its plan", () => {
    expect(finalReviewStart({ plan: { date: "2027-01-07", time: "17:30", mode: "trial-auto", collaborators: [] }, placement: "reels-only", collaborators: ["old"] }, later))
      .toEqual({ where: "trial-manual", autoGraduate: true, collaborators: [], userTags: [], when: "2027-01-07T17:30" });
    // The plan's people tagged win over the cut's own list.
    expect(finalReviewStart({ plan: { date: "2027-01-07", time: "11:00", mode: "normal", collaborators: [], userTags: ["t"] }, userTags: ["old"] }, later)).toMatchObject({ userTags: ["t"] });
    expect(finalReviewStart({ plan: { date: "2027-01-07", time: "11:00", mode: "normal", collaborators: ["a"] } }, later)).toMatchObject({ where: "normal", collaborators: ["a"] });
  });
  it("keeps today's start without a plan", () => {
    expect(finalReviewStart({}, later)).toEqual({ where: "trial-manual", autoGraduate: false, collaborators: undefined, when: later });
    expect(finalReviewStart({ choicesSavedAt: "x" }, later).where).toBe("normal");
    expect(finalReviewStart({ placement: "story" }, later).where).toBe("story");
    expect(finalReviewStart({ userTags: ["saved"] }, later).userTags).toEqual(["saved"]);
    expect(finalReviewStart({ trial: "auto", collaborators: ["b"] }, later)).toMatchObject({ where: "trial-manual", autoGraduate: true, collaborators: ["b"] });
  });
});

describe("SEASON_LABELS", () => {
  it("names every tag for the tile and legend", () => {
    expect(PLAN_SEASONS.map((s) => SEASON_LABELS[s])).toEqual(["Christmas", "Fall throwback", "Winter", "Evergreen"]);
  });
});
