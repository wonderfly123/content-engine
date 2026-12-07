import { describe, expect, it } from "vitest";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { gridTiles, padTiles, offGridReason, pickSelected, toScheduledItems, truncateCaption, withPendingCut, type LiveTile, type ScheduledPost } from "../grid";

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
