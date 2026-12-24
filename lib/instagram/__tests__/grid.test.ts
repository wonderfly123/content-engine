import { describe, expect, it } from "vitest";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { formatIgCount, gridAsOf, gridTiles, padTiles, toIgProfile, offGridReason, pickSelected, plannedItems, refOfPlanId, showsOnGrid, toScheduledItems, truncateCaption, withPendingCut, type LiveTile, type ScheduledPost } from "../grid";

const post = (over: Partial<ScheduledPost>): ScheduledPost => ({
  id: "p1", draftId: "d1", status: "queued", scheduledFor: "2026-12-10T15:00:00Z", format: "reel", ...over,
});
const cut = (over: Partial<ReelCutView>): ReelCutView => ({ ref: "r", stage: "scheduled", postId: "p1", ...over }) as ReelCutView;
const live = (over: Partial<LiveTile>): LiveTile => ({
  id: "m1", permalink: "https://instagram.com/p/x", imageUrl: "i.jpg", timestamp: "2026-12-01T10:00:00Z", mediaType: "IMAGE", productType: "FEED", ...over,
});

describe("offGridReason", () => {
  it("is null for a normal reel or a picture post", () => {
    expect(offGridReason(post({}), null)).toBeNull();
    expect(offGridReason(post({ format: "carousel" }), cut({ kind: "carousel" }))).toBeNull();
  });
  it("reads the cut first", () => {
    expect(offGridReason(post({}), cut({ trial: "manual" }))).toBe("Not on the grid (trial reel)");
    expect(offGridReason(post({}), cut({ placement: "story" }))).toBe("Not on the grid (Story)");
    expect(offGridReason(post({}), cut({ placement: "reels-only" }))).toBe("Not on the grid (Reels tab only)");
    // The cut says normal, so stale draft meta does not matter.
    expect(offGridReason(post({ metaJson: { trialReel: "manual" } }), cut({}))).toBeNull();
  });
  it("falls back to the draft when there is no cut", () => {
    expect(offGridReason(post({ format: "story" }), null)).toBe("Not on the grid (Story)");
    expect(offGridReason(post({ metaJson: { trialReel: "auto" } }), null)).toBe("Not on the grid (trial reel)");
    expect(offGridReason(post({ metaJson: { reelsOnly: true } }), null)).toBe("Not on the grid (Reels tab only)");
  });
});

describe("toScheduledItems", () => {
  it("matches cuts by postId, drops published posts and sorts soonest first", () => {
    const items = toScheduledItems(
      [post({ id: "late", scheduledFor: "2026-12-20T00:00:00Z" }), post({ id: "done", status: "published" }), post({ id: "soon", scheduledFor: "2026-12-08T00:00:00Z" })],
      [cut({ ref: "c1", postId: "soon" }), cut({ ref: "c2", postId: "late", stage: "final_review" })],
    );
    expect(items.map((i) => i.post.id)).toEqual(["soon", "late"]);
    expect(items[0]!.cut?.ref).toBe("c1");
    expect(items[1]!.cut).toBeNull();
  });
});

describe("pickSelected", () => {
  const items = toScheduledItems([post({ id: "a", scheduledFor: "2026-12-12T00:00:00Z" }), post({ id: "b", scheduledFor: "2026-12-09T00:00:00Z" })], []);
  it("defaults to the soonest and honours a valid ?post", () => {
    expect(pickSelected(items, null)!.post.id).toBe("b");
    expect(pickSelected(items, "a")!.post.id).toBe("a");
    expect(pickSelected(items, "nope")!.post.id).toBe("b");
    expect(pickSelected([], "a")).toBeNull();
  });
});

describe("gridTiles", () => {
  const items = toScheduledItems(
    [
      post({ id: "a", scheduledFor: "2026-12-09T00:00:00Z" }),
      post({ id: "b", scheduledFor: "2026-12-12T00:00:00Z" }),
      post({ id: "trial", scheduledFor: "2026-12-10T00:00:00Z", metaJson: { trialReel: "manual" } }),
      post({ id: "bad", scheduledFor: "2026-12-11T00:00:00Z", status: "failed" }),
    ],
    [],
  );
  it("puts the latest scheduled post top-left, then live posts newest first, leaving off-grid and failed posts out", () => {
    const tiles = gridTiles(items, [
      live({ id: "old", timestamp: "2026-11-01T00:00:00Z" }),
      live({ id: "story", productType: "STORY", timestamp: "2026-12-02T00:00:00Z" }),
      live({ id: "new", timestamp: "2026-12-01T00:00:00Z" }),
    ]);
    expect(tiles.map((t) => t.key)).toEqual(["s-b", "s-a", "l-new", "l-old"]);
  });
  it("caps the live posts", () => {
    const many = Array.from({ length: 40 }, (_, i) => live({ id: `m${i}`, timestamp: new Date(2026, 10, 1 + (i % 28), 0, i).toISOString() }));
    expect(gridTiles([], many).length).toBe(30);
    expect(gridTiles([], many, 5).length).toBe(5);
  });
});

describe("truncateCaption", () => {
  it("leaves a short caption whole", () => {
    expect(truncateCaption("Hello\nworld")).toEqual({ text: "Hello\nworld", truncated: false });
  });
  it("cuts at two lines or the character limit", () => {
    expect(truncateCaption("a\nb\nc")).toEqual({ text: "a\nb", truncated: true });
    const r = truncateCaption("word ".repeat(60), 20);
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(20);
  });
});

describe("withPendingCut", () => {
  const base = toScheduledItems(
    [post({ id: "a", scheduledFor: "2026-12-08T10:00:00Z" }), post({ id: "b", scheduledFor: "2026-12-12T10:00:00Z" })],
    [],
  );
  const mine = cut({ ref: "mine", postId: undefined, stage: "final_review" });

  it("places the pending cut by time among the scheduled posts", () => {
    const { items, pending } = withPendingCut(base, mine, { when: "2026-12-10T10:00:00Z", coverAt: 2, mode: "normal" });
    expect(items.map((i) => i.post.id)).toEqual(["a", "pending-mine", "b"]);
    expect(pending.cut?.coverAt).toBe(2);
    expect(pending.offGrid).toBeNull();
    expect(gridTiles(items, []).map((t) => (t.kind === "scheduled" ? t.item.post.id : ""))).toEqual(["b", "pending-mine", "a"]);
  });

  it("is off the grid for a story, a trial reel or the Reels tab only", () => {
    const reason = (mode: Parameters<typeof withPendingCut>[2]["mode"]) => withPendingCut(base, mine, { when: "2026-12-10T10:00:00Z", coverAt: null, mode }).pending.offGrid;
    expect(reason("story")).toBe("Not on the grid (Story)");
    expect(reason("trial-manual")).toBe("Not on the grid (trial reel)");
    expect(reason("trial-auto")).toBe("Not on the grid (trial reel)");
    expect(reason("reels-only")).toBe("Not on the grid (Reels tab only)");
    const { items } = withPendingCut(base, mine, { when: "2026-12-10T10:00:00Z", coverAt: null, mode: "story" });
    expect(gridTiles(items, []).map((t) => (t.kind === "scheduled" ? t.item.post.id : ""))).toEqual(["b", "a"]);
  });

  it("replaces an existing item for the same cut", () => {
    const existing = toScheduledItems([post({ id: "old", scheduledFor: "2026-12-09T10:00:00Z" })], [cut({ ref: "mine", postId: "old" })]);
    const { items } = withPendingCut(existing, cut({ ref: "mine", postId: "old" }), { when: "2026-12-11T10:00:00Z", coverAt: 1, mode: "normal" });
    expect(items.map((i) => i.post.id)).toEqual(["pending-mine"]);
  });
});

describe("padTiles", () => {
  it("fills to a full row of three", () => {
    expect([0, 1, 2, 3, 4, 5].map((n) => padTiles(n))).toEqual([0, 2, 1, 0, 2, 1]);
  });
  it("fills to the cap when set", () => {
    expect(padTiles(1, 12)).toBe(11);
    expect(padTiles(12, 12)).toBe(0);
    expect(padTiles(30, 12)).toBe(0);
  });
});

describe("plannedItems / gridAsOf", () => {
  const instant = (p: { date: string; time: string }) => new Date(`${p.date}T${p.time}:00Z`);
  const planned = (ref: string, date: string, mode: "normal" | "reels-only" | "trial-manual" | "story", over: Partial<ReelCutView> = {}) =>
    cut({ ref, stage: "final_review", postId: undefined, plan: { date, time: "10:00", mode, collaborators: [] }, ...over });

  it("places planned cuts by their plan: grid Reels and pictures on the grid, the rest off it", () => {
    const items = plannedItems([planned("g", "2026-12-10", "normal"), planned("r", "2026-12-10", "reels-only"), planned("t", "2026-12-11", "trial-manual"), planned("c", "2026-12-12", "normal", { kind: "carousel" }), cut({ ref: "s", stage: "scheduled" })], instant);
    expect(items.map((i) => [i.post.id, i.offGrid])).toEqual([
      ["plan-g", null],
      ["plan-r", "Not on the grid (Reels tab only)"],
      ["plan-t", "Not on the grid (trial reel)"],
      ["plan-c", null],
    ]);
    expect(items[0]!.post.scheduledFor).toBe("2026-12-10T10:00:00.000Z");
    expect(refOfPlanId("plan-g")).toBe("g");
    expect(refOfPlanId("p1")).toBeNull();
  });

  it("shows what is due by the date, newest first, above scheduled and live posts", () => {
    const planItems = plannedItems([planned("g1", "2026-12-10", "normal"), planned("g2", "2026-12-20", "normal"), planned("c", "2026-12-12", "normal", { kind: "image" })], instant);
    const scheduled = toScheduledItems([post({ id: "s1", scheduledFor: "2026-12-11T09:00:00Z" })], []);
    const tiles = gridAsOf(scheduled, planItems, [live({ id: "m1" }), live({ id: "late", timestamp: "2026-12-30T00:00:00Z" })], new Date("2026-12-12T23:59:59Z"));
    expect(tiles.map((t) => t.key)).toEqual(["s-plan-c", "s-s1", "s-plan-g1", "l-m1"]);
    expect(gridAsOf(scheduled, planItems, [], new Date("2026-12-31T00:00:00Z")).map((t) => t.key)[0]).toBe("s-plan-g2");
  });

  it("shows a cut once when it is both planned and scheduled", () => {
    const scheduled = toScheduledItems([post({ id: "p1", scheduledFor: "2026-12-10T09:00:00Z" })], [cut({ ref: "g1", postId: "p1" })]);
    const planItems = plannedItems([planned("g1", "2026-12-10", "normal")], instant);
    expect(gridAsOf(scheduled, planItems, [], new Date("2026-12-31T00:00:00Z")).map((t) => t.key)).toEqual(["s-p1"]);
  });
});

describe("toIgProfile", () => {
  it("maps Graph's account fields", () => {
    expect(toIgProfile({
      id: "1", username: "@windandsea", name: "Windandsea", biography: "Coconuts\nSan Diego", profile_picture_url: "https://x/p.jpg",
      followers_count: 12_345, follows_count: 210, media_count: 0,
    })).toEqual({ username: "windandsea", name: "Windandsea", biography: "Coconuts\nSan Diego", pictureUrl: "https://x/p.jpg", posts: 0, followers: 12_345, following: 210 });
  });
  it("leaves out missing, empty or wrong-typed fields", () => {
    const p = toIgProfile({ username: "a", name: "  ", biography: "", followers_count: "12", follows_count: -1, media_count: Number.NaN });
    expect(p).toEqual({ username: "a" });
    expect("name" in p).toBe(false);
    expect(toIgProfile(null)).toEqual({});
  });
});

describe("formatIgCount", () => {
  it("writes small counts in full with commas", () => {
    expect(formatIgCount(0)).toBe("0");
    expect(formatIgCount(987)).toBe("987");
    expect(formatIgCount(9_999)).toBe("9,999");
  });
  it("shortens like Instagram, rounding down and dropping .0", () => {
    expect(formatIgCount(10_000)).toBe("10K");
    expect(formatIgCount(12_345)).toBe("12.3K");
    expect(formatIgCount(12_399)).toBe("12.3K");
    expect(formatIgCount(123_456)).toBe("123K");
    expect(formatIgCount(999_999)).toBe("999K");
    expect(formatIgCount(1_250_000)).toBe("1.2M");
    expect(formatIgCount(2_000_000_000)).toBe("2B");
  });
});

describe("showsOnGrid", () => {
  it("leaves out Stories and Reels Instagram says are not shared to the feed", () => {
    expect(showsOnGrid({ productType: "STORY" })).toBe(false);
    expect(showsOnGrid({ productType: "REELS", sharedToFeed: false })).toBe(false);
  });
  it("keeps grid Reels, Reels Instagram says nothing about, and feed posts", () => {
    expect(showsOnGrid({ productType: "REELS", sharedToFeed: true })).toBe(true);
    expect(showsOnGrid({ productType: "REELS" })).toBe(true);
    expect(showsOnGrid({ productType: "FEED" })).toBe(true);
    expect(showsOnGrid({ productType: "FEED", sharedToFeed: false })).toBe(true);
  });
});
