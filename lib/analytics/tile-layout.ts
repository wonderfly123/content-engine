import { z } from "zod";

/** Every tile on the Analytics page. The order here is the order the page lists them in. */
export const TILE_IDS = [
  "followers",
  "net-new-followers",
  "views",
  "shares-per-1k",
  "saves-per-1k",
  "stayed-past-3s",
  "chart-views",
  "chart-engagement",
  "chart-new-followers",
  "insight-working",
  "insight-avoid",
  "posts",
] as const;

export type TileId = (typeof TILE_IDS)[number];

/** Where one tile sits on the grid, in grid cells. */
export interface TileRect {
  id: TileId;
  x: number;
  y: number;
  w: number;
  h: number;
}

export const GRID_COLS = 12;
/** Grid cell height and the gap between cells, in pixels. */
export const ROW_HEIGHT = 32;
export const GRID_GAP = 16;

/** Bump when the saved shape or the default arrangement changes in a way old saves can't survive. */
export const LAYOUT_VERSION = 1;

/** Smallest a tile can be shrunk to, so nothing ends up useless. */
export const TILE_MIN: Record<TileId, { w: number; h: number }> = {
  followers: { w: 2, h: 3 },
  "net-new-followers": { w: 2, h: 3 },
  views: { w: 2, h: 3 },
  "shares-per-1k": { w: 2, h: 3 },
  "saves-per-1k": { w: 2, h: 3 },
  "stayed-past-3s": { w: 2, h: 3 },
  "chart-views": { w: 3, h: 6 },
  "chart-engagement": { w: 3, h: 6 },
  "chart-new-followers": { w: 3, h: 6 },
  "insight-working": { w: 3, h: 4 },
  "insight-avoid": { w: 3, h: 4 },
  posts: { w: 6, h: 5 },
};

/** Human names, used for the handle labels ("Move Followers"). */
export const TILE_LABEL: Record<TileId, string> = {
  followers: "Followers",
  "net-new-followers": "Net new followers",
  views: "Views",
  "shares-per-1k": "Shares per 1K views",
  "saves-per-1k": "Saves per 1K views",
  "stayed-past-3s": "Stayed past 3 sec",
  "chart-views": "Views by post",
  "chart-engagement": "Engagement rate",
  "chart-new-followers": "New followers per day",
  "insight-working": "What's working",
  "insight-avoid": "Patterns to avoid",
  posts: "Posts",
};

/** Today's page: six stat tiles across, three charts, two insight cards, then the Posts table full width. */
export const DEFAULT_LAYOUT: readonly TileRect[] = [
  { id: "followers", x: 0, y: 0, w: 2, h: 3 },
  { id: "net-new-followers", x: 2, y: 0, w: 2, h: 3 },
  { id: "views", x: 4, y: 0, w: 2, h: 3 },
  { id: "shares-per-1k", x: 6, y: 0, w: 2, h: 3 },
  { id: "saves-per-1k", x: 8, y: 0, w: 2, h: 3 },
  { id: "stayed-past-3s", x: 10, y: 0, w: 2, h: 3 },
  { id: "chart-views", x: 0, y: 3, w: 4, h: 7 },
  { id: "chart-engagement", x: 4, y: 3, w: 4, h: 7 },
  { id: "chart-new-followers", x: 8, y: 3, w: 4, h: 7 },
  { id: "insight-working", x: 0, y: 10, w: 6, h: 5 },
  { id: "insight-avoid", x: 6, y: 10, w: 6, h: 5 },
  { id: "posts", x: 0, y: 15, w: 12, h: 14 },
];

const tileIdSchema = z.enum(TILE_IDS);

/** What goes into localStorage. Ids are checked loosely here so one retired tile doesn't void the whole save. */
export const savedLayoutSchema = z.object({
  version: z.literal(LAYOUT_VERSION),
  items: z.array(
    z.object({
      id: z.string(),
      x: z.number().int().min(0),
      y: z.number().int().min(0),
      w: z.number().int().min(1).max(GRID_COLS),
      h: z.number().int().min(1).max(200),
    }),
  ),
});

export type SavedLayout = z.infer<typeof savedLayoutSchema>;

/** One key per brand, so switching brands never shows another brand's arrangement. */
export const layoutStorageKey = (brandId: string): string => `analytics-layout:v${LAYOUT_VERSION}:${brandId}`;

/** The shape to write to localStorage for a layout. */
export const toSavedLayout = (layout: readonly TileRect[]): SavedLayout => ({
  version: LAYOUT_VERSION,
  items: layout.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })),
});

const copyDefaults = (defaults: readonly TileRect[]): TileRect[] => defaults.map((t) => ({ ...t }));

/**
 * Turn whatever was read back from storage into a full layout.
 * Missing, stale-version or invalid saves give the defaults; unknown ids are dropped;
 * a tile that is new since the save is added at the bottom; sizes are held to each tile's minimum.
 */
export function mergeSavedLayout(saved: unknown, defaults: readonly TileRect[] = DEFAULT_LAYOUT): TileRect[] {
  const parsed = savedLayoutSchema.safeParse(saved);
  if (!parsed.success) return copyDefaults(defaults);

  const out: TileRect[] = [];
  const seen = new Set<TileId>();
  for (const item of parsed.data.items) {
    const id = tileIdSchema.safeParse(item.id);
    if (!id.success || seen.has(id.data)) continue;
    seen.add(id.data);
    const min = TILE_MIN[id.data];
    const w = Math.min(GRID_COLS, Math.max(item.w, min.w));
    out.push({ id: id.data, x: Math.min(item.x, GRID_COLS - w), y: item.y, w, h: Math.max(item.h, min.h) });
  }

  // Tiles added since the save go underneath everything else, in their default size.
  let bottom = out.reduce((m, t) => Math.max(m, t.y + t.h), 0);
  for (const d of defaults) {
    if (seen.has(d.id)) continue;
    out.push({ ...d, x: 0, y: bottom });
    bottom += d.h;
  }
  return out;
}

/** Tile ids in reading order (top to bottom, then left to right). The phone layout stacks them this way. */
export function stackOrder(layout: readonly TileRect[]): TileId[] {
  return [...layout].sort((a, b) => a.y - b.y || a.x - b.x).map((t) => t.id);
}

/** Pixel height of a tile that is h cells tall. */
export const tileHeightPx = (h: number): number => h * ROW_HEIGHT + (h - 1) * GRID_GAP;
