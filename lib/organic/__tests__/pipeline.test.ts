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
      ["scheduled", 2, "/calendar"],
      ["published", 1, "/calendar"],
    ]);
    expect(cols[1]!.cards.every((c) => c.href === "/instagram/cuts")).toBe(true);
    expect(cols[3]!.cards[0]!.href).toBe("/calendar?post=q");
    expect(cols[3]!.cards.find((c) => c.id === "f")!.tone).toBe("danger");
    expect(cols[4]!.cards[0]!.href).toBe("/analytics/post/d");
  });

  it("carries the true post totals for the Scheduled and Published headers", () => {
    const cols = buildPipeline([], [post({ id: "q" })], { scheduled: 105, published: 12 });
    expect(cols[3]!.cards).toHaveLength(1);
    expect(cols[3]!.total).toBe(105);
    expect(cols[4]!.total).toBe(12);
    expect(buildPipeline([], [post({})])[3]!.total).toBeUndefined();
  });

  it("lists a first-review cut being finished in Final review, first, and not in Review and edit", () => {
    const cols = buildPipeline([cut({ id: "1", stage: "cut_review", finishing: true }), cut({ id: "2", stage: "cut_review" }), cut({ id: "3", stage: "final_review", job: "a-job" })], null);
    expect(cols[1]!.cards.map((c) => c.id)).toEqual(["job1/2"]);
    expect(cols[2]!.cards.map((c) => c.id)).toEqual(["job1/1", "a-job/3"]);
    expect(cols[2]!.cards[0]!.detail).toContain("finishing your video");
    expect(cols[2]!.cards[1]!.detail).not.toContain("finishing");
  });

  it("keeps a sent-back cut that is finishing out of the Claude queue", () => {
    const cols = buildPipeline([cut({ id: "1", stage: "cut_review", changesRequested: { note: "x" } as never, finishing: true })], null);
    expect(cols[0]!.cards).toHaveLength(0);
    expect(cols[1]!.cards).toHaveLength(0);
    expect(cols[2]!.cards).toHaveLength(1);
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

  it("has no Plan column and counts planned Final review cuts on Final review", () => {
    const plan = (date: string) => ({ date, time: "11:00", mode: "normal" as const, collaborators: [] });
    const cols = buildPipeline([cut({ id: "1", stage: "final_review", plan: plan("2027-01-02") }), cut({ id: "2", stage: "final_review", plan: plan("2026-12-10") }), cut({ id: "3", stage: "final_review" }), cut({ id: "4", stage: "scheduled", plan: plan("2026-12-11") })], []);
    expect(cols.some((c) => (c.key as string) === "plan")).toBe(false);
    const final = cols.find((c) => c.key === "final")!;
    expect(final.cards).toHaveLength(3);
    expect(final.planned).toBe(2);
  });

  it("sorts Final review by planned date then time, unplanned after in their current order", () => {
    const plan = (date: string, time: string) => ({ date, time, mode: "normal" as const, collaborators: [] });
    const cols = buildPipeline([
      cut({ id: "a", job: "j1", stage: "final_review" }),
      cut({ id: "b", job: "j2", stage: "final_review", plan: plan("2027-01-05", "09:00") }),
      cut({ id: "c", job: "j3", stage: "final_review", plan: plan("2027-01-04", "18:00") }),
      cut({ id: "d", job: "j4", stage: "final_review", plan: plan("2027-01-04", "09:00") }),
      cut({ id: "e", job: "j5", stage: "final_review" }),
    ], []);
    const ids = cols.find((c) => c.key === "final")!.cards.map((c) => c.cut!.id);
    expect(ids).toEqual(["d", "c", "b", "a", "e"]);
  });

  it("lists every card (no cap) and carries the cut, its length and planned date for the board", () => {
    const many = Array.from({ length: 12 }, (_, i) => cut({ id: String(i), stage: "final_review", seconds: 30, plan: i === 0 ? { date: "2026-12-20", time: "11:00", mode: "normal" as const, collaborators: [] } : undefined }));
    const final = buildPipeline(many, []).find((c) => c.key === "final")!;
    expect(final.cards).toHaveLength(12);
    expect(final.cards[0]!.cut).toBe(many[0]);
    expect(final.cards[0]).toMatchObject({ length: "30s", plannedDate: "2026-12-20" });
    expect(final.cards[1]!.plannedDate).toBeUndefined();
    expect(buildPipeline([], [post({})])[3]!.cards[0]!.cut).toBeUndefined();
  });

  it("gives scheduled and published cards the cut they came from, for the thumbnail", () => {
    const src = cut({ id: "9", stage: "scheduled", postId: "q" } as never);
    const gone = cut({ id: "8", stage: "posted", postId: "p" } as never);
    const cols = buildPipeline([src, gone], [post({ id: "q" }), post({ id: "p", status: "published" })]);
    expect(cols[3]!.cards[0]!.cut).toBe(src);
    expect(cols[4]!.cards[0]!.cut).toBe(gone);
  });

  it("marks post cards with their post id, and never cut cards", () => {
    const src = cut({ id: "9", stage: "scheduled", postId: "q" } as never);
    const cols = buildPipeline([src, cut({ id: "3", stage: "final_review" })], [post({ id: "q" }), post({ id: "p", status: "published" })]);
    expect(cols[3]!.cards[0]).toMatchObject({ postId: "q", cut: src });
    expect(cols[4]!.cards[0]!.postId).toBe("p");
    expect(cols.slice(0, 3).flatMap((c) => c.cards).every((c) => c.postId === undefined && c.cut)).toBe(true);
  });

  it("marks a source as unavailable instead of showing it as empty", () => {
    const cols = buildPipeline(null, []);
    expect(cols.map((c) => c.available)).toEqual([false, false, false, true, true]);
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
