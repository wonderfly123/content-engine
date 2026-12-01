"use client";

import { useCallback, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";

export const DENSITIES = [4, 5, 6] as const;
export type AssetDensity = (typeof DENSITIES)[number];
const KEY = "assetGridDensity";
const DEFAULT_DENSITY: AssetDensity = 5;

/** Grid column classes, written out in full so Tailwind keeps them. */
export const DENSITY_CLASS: Record<AssetDensity, string> = {
  4: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4",
  5: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5",
  6: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-6",
};

const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};
function read(): AssetDensity {
  try {
    const n = Number(localStorage.getItem(KEY));
    return (DENSITIES as readonly number[]).includes(n) ? (n as AssetDensity) : DEFAULT_DENSITY;
  } catch {
    return DEFAULT_DENSITY;
  }
}

/** The remembered density; server and first client render use the default so the markup agrees. */
export function useAssetDensity(): [AssetDensity, (v: AssetDensity) => void] {
  const density = useSyncExternalStore(subscribe, read, () => DEFAULT_DENSITY);
  const set = useCallback((v: AssetDensity) => {
    try {
      localStorage.setItem(KEY, String(v));
    } catch {
      // Not remembered; still applies for this visit through the listeners below.
    }
    listeners.forEach((l) => l());
  }, []);
  return [density, set];
}

const LABEL: Record<AssetDensity, string> = { 4: "Large cards, 4 columns", 5: "Medium cards, 5 columns", 6: "Small cards, 6 columns" };

/** Three buttons, one per column count. Desktop only: below `lg` the grid is fixed, so the control would do nothing. */
export function DensityControl({ value, onChange }: { value: AssetDensity; onChange: (v: AssetDensity) => void }) {
  return (
    <div role="group" aria-label="Grid density" className="hidden items-center rounded-md border p-0.5 lg:inline-flex">
      {[...DENSITIES].reverse().map((c) => (
        <button
          key={c}
          type="button"
          aria-label={LABEL[c]}
          aria-pressed={value === c}
          title={LABEL[c]}
          onClick={() => onChange(c)}
          className={cn("flex h-7 w-8 items-center justify-center rounded text-xs tabular-nums", value === c ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent")}
        >
          {c}
        </button>
      ))}
    </div>
  );
}
