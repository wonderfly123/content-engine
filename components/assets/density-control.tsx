"use client";

import { useCallback, useRef, useSyncExternalStore, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import { DEFAULT_GRID_SIZE, GRID_SIZES, GRID_SIZE_KEY, parseGridSize, type GridSize } from "@/lib/assets/grid-size";
import { HoverTip } from "@/components/ui/hover-tip";

const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => e.key === GRID_SIZE_KEY && cb();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
};
function read(): GridSize {
  try {
    return parseGridSize(localStorage.getItem(GRID_SIZE_KEY));
  } catch {
    return DEFAULT_GRID_SIZE;
  }
}

/** The remembered tile size. Server render and hydration use medium; the stored value is applied after mount. */
export function useGridSize(): [GridSize, (v: GridSize) => void] {
  const size = useSyncExternalStore(subscribe, read, () => DEFAULT_GRID_SIZE);
  const set = useCallback((v: GridSize) => {
    try {
      localStorage.setItem(GRID_SIZE_KEY, v);
    } catch {
      // Not remembered; still applies for this visit through the listeners.
    }
    listeners.forEach((l) => l());
  }, []);
  return [size, set];
}

const LABEL: Record<GridSize, string> = { small: "Small tiles", medium: "Medium tiles", large: "Large tiles" };
const DOTS: Record<GridSize, { cols: number; rows: number; size: number }> = {
  small: { cols: 4, rows: 2, size: 2.5 },
  medium: { cols: 3, rows: 2, size: 3.5 },
  large: { cols: 2, rows: 2, size: 5.5 },
};

function GridIcon({ size }: { size: GridSize }) {
  const { cols, rows, size: s } = DOTS[size];
  const gap = 1.5;
  const w = cols * s + (cols - 1) * gap;
  const h = rows * s + (rows - 1) * gap;
  const rects = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) rects.push(<rect key={`${r}-${c}`} x={c * (s + gap)} y={r * (s + gap)} width={s} height={s} rx={0.6} />);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} fill="currentColor" aria-hidden>
      {rects}
    </svg>
  );
}

/** Three icon buttons (small, medium, large tiles) as one radio group. */
export function DensityControl({ value, onChange }: { value: GridSize; onChange: (v: GridSize) => void }) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = GRID_SIZES[(GRID_SIZES.indexOf(value) + step + GRID_SIZES.length) % GRID_SIZES.length];
    onChange(next);
    refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Tile size" onKeyDown={onKeyDown} className="inline-flex items-center overflow-hidden rounded-md border">
      {GRID_SIZES.map((s) => {
        const on = value === s;
        return (
          <HoverTip content={LABEL[s]}><button
            key={s}
            ref={(el) => {
              refs.current[s] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={LABEL[s]}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(s)}
            className={cn(
              "flex h-7 w-9 items-center justify-center border-b-2 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              on ? "border-primary bg-primary/10 text-foreground" : "border-transparent text-muted-foreground hover:bg-accent",
            )}
          >
            <GridIcon size={s} />
          </button></HoverTip>
        );
      })}
    </div>
  );
}
