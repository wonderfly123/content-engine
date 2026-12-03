import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYOUT,
  GRID_COLS,
  LAYOUT_VERSION,
  TILE_IDS,
  TILE_MIN,
  mergeSavedLayout,
  stackOrder,
  toSavedLayout,
  type TileRect,
} from "../tile-layout";

const byId = (l: TileRect[], id: string) => l.find((t) => t.id === id);

describe("default layout", () => {
  it("has every tile exactly once, inside the grid and at or above its minimum", () => {
    expect(DEFAULT_LAYOUT.map((t) => t.id).sort()).toEqual([...TILE_IDS].sort());
    for (const t of DEFAULT_LAYOUT) {
      expect(t.x + t.w).toBeLessThanOrEqual(GRID_COLS);
      expect(t.w).toBeGreaterThanOrEqual(TILE_MIN[t.id].w);
      expect(t.h).toBeGreaterThanOrEqual(TILE_MIN[t.id].h);
    }
  });

  it("reads top to bottom as stats, charts, insights, posts", () => {
    const order = stackOrder([...DEFAULT_LAYOUT]);
    expect(order.slice(0, 6)).toEqual(TILE_IDS.slice(0, 6));
    expect(order.slice(6, 9)).toEqual(["chart-views", "chart-engagement", "chart-new-followers"]);
    expect(order.slice(9)).toEqual(["insight-working", "insight-avoid", "posts"]);
  });
});

describe("mergeSavedLayout", () => {
  it("falls back to defaults for missing, wrong-shape or stale-version saves", () => {
    expect(mergeSavedLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(mergeSavedLayout("nope")).toEqual(DEFAULT_LAYOUT);
    expect(mergeSavedLayout({ version: LAYOUT_VERSION + 1, items: [] })).toEqual(DEFAULT_LAYOUT);
    expect(mergeSavedLayout({ version: LAYOUT_VERSION, items: [{ id: "views", x: -1, y: 0, w: 2, h: 3 }] })).toEqual(DEFAULT_LAYOUT);
    expect(mergeSavedLayout({ version: LAYOUT_VERSION, items: [{ id: "views", x: 0, y: 0, w: 2.5, h: 3 }] })).toEqual(DEFAULT_LAYOUT);
  });

  it("returns copies, so callers can't change the defaults", () => {
    const l = mergeSavedLayout(null);
    l[0]!.x = 9;
    expect(DEFAULT_LAYOUT[0]!.x).toBe(0);
  });

  it("round-trips a saved layout", () => {
    const moved = DEFAULT_LAYOUT.map((t) => (t.id === "posts" ? { ...t, y: 0, h: 8 } : t));
    const merged = mergeSavedLayout(toSavedLayout(moved));
    expect(byId(merged, "posts")).toMatchObject({ y: 0, h: 8 });
    expect(merged).toHaveLength(TILE_IDS.length);
  });

  it("drops unknown ids and duplicates", () => {
    const saved = toSavedLayout(DEFAULT_LAYOUT);
    saved.items.push({ id: "retired-tile", x: 0, y: 40, w: 3, h: 3 }, { ...saved.items[0]! });
    const merged = mergeSavedLayout(saved);
    expect(merged.map((t) => t.id).sort()).toEqual([...TILE_IDS].sort());
  });

  it("appends a tile that is new since the save at the bottom", () => {
    const saved = toSavedLayout(DEFAULT_LAYOUT.filter((t) => t.id !== "chart-engagement"));
    const bottom = Math.max(...saved.items.map((t) => t.y + t.h));
    const merged = mergeSavedLayout(saved);
    expect(byId(merged, "chart-engagement")).toMatchObject({ x: 0, y: bottom, w: 4, h: 7 });
  });

  it("holds saved sizes to the tile minimum and inside the grid", () => {
    const saved = toSavedLayout(DEFAULT_LAYOUT);
    const posts = saved.items.find((t) => t.id === "posts")!;
    Object.assign(posts, { x: 10, w: 2, h: 1 });
    const merged = mergeSavedLayout(saved);
    const p = byId(merged, "posts")!;
    expect(p.w).toBe(TILE_MIN.posts.w);
    expect(p.h).toBe(TILE_MIN.posts.h);
    expect(p.x + p.w).toBeLessThanOrEqual(GRID_COLS);
  });
});

describe("stackOrder", () => {
  it("sorts by row then column", () => {
    const l: TileRect[] = [
      { id: "views", x: 6, y: 0, w: 2, h: 3 },
      { id: "posts", x: 0, y: 3, w: 12, h: 5 },
      { id: "followers", x: 0, y: 0, w: 2, h: 3 },
      { id: "shares-per-1k", x: 0, y: 8, w: 2, h: 3 },
    ];
    expect(stackOrder(l)).toEqual(["followers", "views", "posts", "shares-per-1k"]);
  });
});
