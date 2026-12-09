import { describe, expect, it } from "vitest";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { buildPipeline, lightMetrics, type PipelinePost } from "../pipeline";

const cut = (over: Partial<ReelCutView>): ReelCutView =>
  ({ id: "a", title: "Cut A", seconds: 30, mode: "music", stage: "cut_review", preview: "p.mp4", job: "job1", brand: "b", ...over }) as ReelCutView;
const post = (over: Partial<PipelinePost>): PipelinePost => ({
  id: "p1", draftId: "d1", channel: "instagram", format: "reel", status: "queued", scheduledFor: "2026-12-01T15:00:00Z", ...over,
});

describe("buildPipeline", () => {
  it("puts reels and posts in their columns, each linking to the existing page", () => {
    const cols = buildPipeline(
      [cut({ id: "1", stage: "cut_review" }), cut({ id: "2", stage: "voiceover" }), cut({ id: "3", stage: "final_review" }), cut({ id: "4", stage: "editing" }), cut({ id: "5", stage: "posted" })],
      [post({ id: "q" }), post({ id: "f", status: "failed" }), post({ id: "d", status: "published", draftId: "d9" })],
    );
    expect(cols.map((c) => [c.key, c.cards.length, c.href])).toEqual([
      ["claude", 0, "/instagram/claude"],
      ["review", 2, "/instagram/cuts"],
      ["final", 2, "/instagram/final"],
      ["plan", 0, "/instagram/plan"],
      ["scheduled", 2, "/instagram/scheduled"],
      ["published", 1, "/calendar"],
    ]);
    expect(cols[1]!.cards.every((c) => c.href === "/instagram/cuts")).toBe(true);
    expect(cols[4]!.cards[0]!.href).toBe("/instagram/scheduled?post=q");
    expect(cols[4]!.cards.find((c) => c.id === "f")!.tone).toBe("danger");
    expect(cols[5]!.cards[0]!.href).toBe("/analytics/post/d");
  });

  it("puts a sent-back cut in the Claude queue, and back in Review once the changes are cleared", () => {
    const sent = cut({ id: "1", stage: "cut_review", changesRequested: true, job: "jobX", seconds: 22 });
    const cols = buildPipeline([sent, cut({ id: "2", stage: "voiceover", changesRequested: true }), cut({ id: "3" })], []);
    expect(cols[1]!.cards.map((c) => c.id)).toEqual(["job1/3"]);
    expect(cols[0]!.cards.map((c) => c.id)).toEqual(["job1/2", "jobX/1"]);
    expect(cols[0]!.cards[1]).toMatchObject({ detail: "jobX · 22s", href: "/instagram/claude" });
    const cleared = buildPipeline([{ ...sent, changesRequested: false }], []);
    expect(cleared[1]!.cards).toHaveLength(1);
    expect(cleared[0]!.cards).toHaveLength(0);
  });

  it("lists planned Final review cuts in Plan, soonest first", () => {
    const plan = (date: string) => ({ date, time: "11:00", mode: "normal" as const, collaborators: [] });
    const cols = buildPipeline([cut({ id: "1", stage: "final_review", plan: plan("2027-01-02") }), cut({ id: "2", stage: "final_review", plan: plan("2026-12-10") }), cut({ id: "3", stage: "final_review" }), cut({ id: "4", stage: "scheduled", plan: plan("2026-12-11") })], []);
    const planCol = cols.find((c) => c.key === "plan")!;
    expect(planCol.cards.map((c) => c.id)).toEqual(["job1/2", "job1/1"]);
    expect(planCol.cards[0]).toMatchObject({ href: "/instagram/plan", detail: expect.stringContaining("11:00") });
  });

  it("marks a source as unavailable instead of showing it as empty", () => {
    const cols = buildPipeline(null, []);
    expect(cols.map((c) => c.available)).toEqual([false, false, false, false, true, true]);
    expect(cols.every((c) => c.cards.length === 0)).toBe(true);
  });
});

describe("lightMetrics", () => {
  const base = { followers: { total: null, gained: null, lost: null, net: null }, views: 0, sharesPer1kViews: null, savesPer1kViews: null, stayedPast3sPct: null, postsPublished: 0 };
  it("is empty when the brand has no data", () => {
    expect(lightMetrics(null)).toEqual([]);
    expect(lightMetrics(base)).toEqual([]);
  });
  it("shows only the numbers that exist", () => {
    const m = lightMetrics({ ...base, followers: { total: 1200, gained: 30, lost: 10, net: 20 }, views: 5000, postsPublished: 4, stayedPast3sPct: 61.4 });
    expect(m.map((x) => x.label)).toEqual(["Followers", "Net new followers", "Views", "Posts published", "Stayed past 3 sec"]);
    expect(m[1]).toMatchObject({ value: "+20", note: "30 gained · 10 lost" });
    expect(m[4]!.value).toBe("61%");
  });
});
