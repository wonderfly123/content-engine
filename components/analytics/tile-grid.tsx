"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import ReactGridLayout, { useContainerWidth, verticalCompactor, type Layout } from "react-grid-layout";
import { GripVertical } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  GRID_COLS,
  GRID_GAP,
  ROW_HEIGHT,
  TILE_IDS,
  TILE_LABEL,
  TILE_MIN,
  stackOrder,
  tileHeightPx,
  type TileId,
  type TileRect,
} from "@/lib/analytics/tile-layout";

/** One card on the page and the id the layout knows it by. */
export interface AnalyticsTile {
  id: TileId;
  node: ReactNode;
}

interface TileGridProps {
  tiles: AnalyticsTile[];
  layout: TileRect[];
  /** Called when a drag or resize ends, with the settled layout. */
  onLayoutChange: (layout: TileRect[]) => void;
  /** Show the handles and allow drag and resize (desktop only). */
  editing: boolean;
}

const DESKTOP_QUERY = "(min-width: 768px)";
const knownIds = new Set<string>(TILE_IDS);

/** True from the md breakpoint up. Starts true so the server render and first client render match. */
function useIsDesktop(): boolean {
  const [desktop, setDesktop] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_QUERY);
    const sync = () => setDesktop(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return desktop;
}

/**
 * The Analytics cards on a 12-column grid. In edit mode each can be dragged by its grip
 * and resized from its corner; below md they just stack in reading order.
 */
export function TileGrid({ tiles, layout, onLayoutChange, editing }: TileGridProps) {
  const desktop = useIsDesktop();
  const { width, containerRef } = useContainerWidth({ initialWidth: 1216 });
  const rootRef = useRef<HTMLDivElement | null>(null);

  const nodes = new Map(tiles.map((t) => [t.id, t.node]));
  const placed = layout.filter((t) => nodes.has(t.id));
  const canEdit = editing && desktop;

  // The corner resize handle is made by the library; give each one a name for screen readers.
  useEffect(() => {
    if (!canEdit) return;
    rootRef.current?.querySelectorAll<HTMLElement>("[data-tile-id]").forEach((el) => {
      const id = el.dataset.tileId as TileId;
      const handle = el.querySelector<HTMLElement>(":scope > .react-resizable-handle");
      if (!handle) return;
      handle.setAttribute("role", "button");
      handle.setAttribute("aria-label", `Resize ${TILE_LABEL[id]}`);
    });
  });

  const items = placed.map((t) => ({
    i: t.id,
    x: t.x,
    y: t.y,
    w: t.w,
    h: t.h,
    minW: TILE_MIN[t.id].w,
    minH: TILE_MIN[t.id].h,
  }));

  // Settled layout after a drag or resize, kept to ids we know and handed up to be saved.
  const commit = (next: Layout) => {
    onLayoutChange(
      next
        .filter((l) => knownIds.has(l.i))
        .map((l) => ({ id: l.i as TileId, x: l.x, y: l.y, w: l.w, h: l.h })),
    );
  };

  // The container stays mounted across the breakpoint so its width keeps being measured.
  return (
    <div
      ref={(el) => {
        rootRef.current = el;
        (containerRef as { current: HTMLDivElement | null }).current = el;
      }}
      className={cn(canEdit && "select-none")}
    >
      {desktop ? (
        <ReactGridLayout
          className={canEdit ? "tile-grid-editing" : undefined}
          width={width}
          layout={items}
          gridConfig={{ cols: GRID_COLS, rowHeight: ROW_HEIGHT, margin: [GRID_GAP, GRID_GAP], containerPadding: [0, 0] }}
          dragConfig={{ enabled: canEdit, handle: ".tile-drag-handle", enableUserSelectHack: false }}
          resizeConfig={{ enabled: canEdit, handles: ["se"], enableUserSelectHack: false }}
          compactor={verticalCompactor}
          onDragStop={(next) => commit(next)}
          onResizeStop={(next) => commit(next)}
        >
          {placed.map((t) => (
            <div
              key={t.id}
              data-tile-id={t.id}
              className={cn("rounded-xl", canEdit && "outline-dashed outline-1 outline-offset-2 outline-muted-foreground/40")}
            >
              {nodes.get(t.id)}
              {canEdit && (
                <button
                  type="button"
                  aria-label={`Move ${TILE_LABEL[t.id]}`}
                  className="tile-drag-handle absolute right-2 top-2 z-10 flex size-7 cursor-grab touch-none items-center justify-center rounded-md border bg-background/90 text-muted-foreground shadow-xs hover:text-foreground active:cursor-grabbing"
                >
                  <GripVertical className="size-4" aria-hidden />
                </button>
              )}
            </div>
          ))}
        </ReactGridLayout>
      ) : (
        <div className="flex flex-col gap-4">
          {stackOrder(placed).map((id) => {
            const rect = placed.find((t) => t.id === id)!;
            return (
              <div key={id} style={{ height: tileHeightPx(rect.h) }}>
                {nodes.get(id)}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
