export const GRID_SIZES = ["small", "medium", "large"] as const;
export type GridSize = (typeof GRID_SIZES)[number];
export const DEFAULT_GRID_SIZE: GridSize = "medium";
export const GRID_SIZE_KEY = "assets.gridSize";

/** Grid column classes, written out in full so Tailwind keeps them. Medium is the original layout. */
export const GRID_SIZE_CLASS: Record<GridSize, string> = {
  small: "grid-cols-3 sm:grid-cols-5 lg:grid-cols-9",
  medium: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5",
  large: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
};

/** Reads the stored value; anything unknown falls back to medium. */
export function parseGridSize(raw: string | null | undefined): GridSize {
  return (GRID_SIZES as readonly string[]).includes(raw ?? "") ? (raw as GridSize) : DEFAULT_GRID_SIZE;
}
