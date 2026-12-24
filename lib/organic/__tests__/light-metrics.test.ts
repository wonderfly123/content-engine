import { describe, expect, it } from "vitest";
import { comparisonLabel, lightMetrics, parseSavedPeriod, topPost, type LightCurrent } from "../light-metrics";

const base: LightCurrent = { followers: { total: null, gained: null, lost: null, net: null }, views: 0, stayedPast3sPct: null, postsPublished: 0 };
const full: LightCurrent = { followers: { total: 1200, gained: 46, lost: 51, net: -5 }, views: 1120, stayedPast3sPct: 61.4, postsPublished: 4 };
const tile = (tiles: ReturnType<typeof lightMetrics>, label: string) => tiles.find((t) => t.label === label)!;

describe("lightMetrics", () => {
  it("is empty when the brand has no data", () => {
    expect(lightMetrics(null, null, "previous 30 days")).toEqual([]);
    expect(lightMetrics(base, null, "previous 30 days")).toEqual([]);
  });

  it("leaves out numbers that are not reported", () => {
    const m = lightMetrics({ ...base, views: 10 }, null, "previous 30 days");
    expect(m.map((t) => t.label)).toEqual(["Views"]);
  });

  it("shows followers, views and watch-past-3s with plain notes", () => {
    const m = lightMetrics(full, null, "previous 30 days");
    expect(m.map((t) => t.label)).toEqual(["Followers", "Views", "Kept watching past 3 sec"]);
    expect(m[0]).toMatchObject({ value: (1200).toLocaleString(), note: "−5 in this period", hover: "46 gained · 51 lost" });
    expect(m[2]!.value).toBe("61%");
  });

  it("words the follower change, and omits it when unknown", () => {
    const note = (net: number | null) => lightMetrics({ ...full, followers: { total: 10, gained: null, lost: null, net } }, null, "previous 7 days")[0]!;
    expect(note(12).note).toBe("+12 in this period");
    expect(note(0).note).toBe("No change in this period");
    expect(note(null).note).toBeUndefined();
    expect(note(12).hover).toBeUndefined();
  });

  it("leaves the follower change out for all time, where there is no period to compare", () => {
    expect(lightMetrics({ ...full, followers: { total: 10, gained: null, lost: null, net: 1 } }, null, null)[0]!.note).toBeUndefined();
  });

  it("trends views in percent: up, down, and about the same", () => {
    const views = (previous: number) => tile(lightMetrics(full, { views: previous, stayedPast3sPct: null }, "previous 30 days"), "Views").trend;
    expect(views(1000)).toEqual({ direction: "up", text: "12% vs previous 30 days" });
    expect(views(1400)).toEqual({ direction: "down", text: "20% vs previous 30 days" });
    expect(views(1125)).toEqual({ direction: "flat", text: "About the same" });
  });

  it("trends the 3-second number in points, not percent", () => {
    const stayed = (previous: number | null) => tile(lightMetrics(full, { views: 0, stayedPast3sPct: previous }, "previous 7 days"), "Kept watching past 3 sec").trend;
    expect(stayed(58.4)).toEqual({ direction: "up", text: "3 pts vs previous 7 days" });
    expect(stayed(62.4)).toEqual({ direction: "down", text: "1 pt vs previous 7 days" });
    expect(stayed(61)).toEqual({ direction: "flat", text: "About the same" });
    expect(stayed(null)).toBeUndefined();
    expect(stayed(0)).toBeUndefined();
  });

  it("has no trend for all time, a missing previous, or a previous of zero", () => {
    const trends = (previous: Parameters<typeof lightMetrics>[1], label: string | null) => lightMetrics(full, previous, label).filter((t) => t.trend);
    expect(trends({ views: 100, stayedPast3sPct: 50 }, null)).toEqual([]);
    expect(trends(null, "previous 30 days")).toEqual([]);
    expect(trends({ views: 0, stayedPast3sPct: null }, "previous 30 days")).toEqual([]);
    expect(trends({ views: null, stayedPast3sPct: null }, "previous 30 days")).toEqual([]);
  });
});

describe("comparisonLabel", () => {
  it("names the previous window", () => {
    expect(comparisonLabel({ range: "7d", from: null, to: null })).toBe("previous 7 days");
    expect(comparisonLabel({ range: "90d", from: null, to: null })).toBe("previous 90 days");
    expect(comparisonLabel({ range: "all", from: null, to: null })).toBeNull();
  });
  it("counts the days of a custom period, both ends included", () => {
    expect(comparisonLabel({ range: "custom", from: "2026-12-01", to: "2026-12-14" })).toBe("the 14 days before");
    expect(comparisonLabel({ range: "custom", from: "2026-12-01", to: "2026-12-01" })).toBe("the day before");
  });
});

describe("parseSavedPeriod", () => {
  const fallback = { range: "30d", from: null, to: null };
  it("reads a saved choice", () => {
    expect(parseSavedPeriod('{"range":"7d"}')).toEqual({ range: "7d", from: null, to: null });
    expect(parseSavedPeriod('{"range":"custom","from":"2026-12-01","to":"2026-12-14"}')).toEqual({ range: "custom", from: "2026-12-01", to: "2026-12-14" });
  });
  it("falls back to 30 days for anything unusable", () => {
    for (const raw of [null, "", "nope", "null", '{"range":"1y"}', '{"range":"custom"}', '{"range":"custom","from":"2026-13-01","to":"2026-12-14"}', '{"range":"custom","from":"2026-12-14","to":"2026-12-01"}']) {
      expect(parseSavedPeriod(raw)).toEqual(fallback);
    }
  });
});

describe("topPost", () => {
  const p = (postId: string, views: number | null) => ({ postId, title: postId, thumbnailUrl: null, views });
  it("picks the post with the most views", () => {
    expect(topPost([p("a", 10), p("b", 300), p("c", null)])!.postId).toBe("b");
  });
  it("is null when no post has views", () => {
    expect(topPost([])).toBeNull();
    expect(topPost(undefined)).toBeNull();
    expect(topPost([p("a", 0), p("b", null)])).toBeNull();
  });
});
