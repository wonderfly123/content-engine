// Pure maths for the horizontal cut lanes (components/reels/cut-lane.tsx).
// `step` is one tile plus the gap after it, in pixels.

export interface LaneReadout {
  first: number;
  last: number;
  total: number;
}

/** 1-based first and last tile in view, e.g. 1–5 of 108. Tiles snap, so the first tile is the one nearest the left edge. */
export function laneReadout(scrollLeft: number, clientWidth: number, step: number, total: number): LaneReadout {
  if (total <= 0 || step <= 0) return { first: 0, last: 0, total: Math.max(0, total) };
  const first = Math.min(total, Math.max(1, Math.floor((scrollLeft + step / 2) / step) + 1));
  // A tile counts as in view once most of it is: allow the trailing gap and a pixel of rounding.
  const last = Math.min(total, Math.max(first, Math.floor((scrollLeft + clientWidth + 2) / step + 0.1)));
  return { first, last, total };
}

/** How many tiles make up one "page" of the lane (at least one). */
export function tilesPerPage(clientWidth: number, step: number): number {
  if (step <= 0) return 1;
  return Math.max(1, Math.round(clientWidth / step));
}

/** Where to scroll for the previous (-1) or next (1) page, snapped to a tile and kept inside the scrollable range. */
export function pageScrollTarget(scrollLeft: number, clientWidth: number, step: number, direction: 1 | -1, maxScroll: number): number {
  if (step <= 0) return scrollLeft;
  const current = Math.round(scrollLeft / step);
  const target = (current + direction * tilesPerPage(clientWidth, step)) * step;
  return Math.min(Math.max(0, maxScroll), Math.max(0, target));
}

export function laneEdges(scrollLeft: number, clientWidth: number, scrollWidth: number): { canPrev: boolean; canNext: boolean; fits: boolean } {
  const max = Math.max(0, scrollWidth - clientWidth);
  return { canPrev: scrollLeft > 1, canNext: scrollLeft < max - 1, fits: max <= 1 };
}
