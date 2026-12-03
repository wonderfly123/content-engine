"use client";

import { useCallback, useEffect, useState } from "react";
import { layoutStorageKey, mergeSavedLayout, toSavedLayout, type TileRect } from "@/lib/analytics/tile-layout";

/**
 * The Analytics tile layout for one brand, saved in this browser only.
 * Starts on the default layout (same as the server render) and swaps in the saved one after mount.
 */
export function useTileLayout(brandId: string | undefined) {
  const [layout, setLayout] = useState<TileRect[]>(() => mergeSavedLayout(null));

  useEffect(() => {
    if (!brandId) {
      setLayout(mergeSavedLayout(null));
      return;
    }
    try {
      const raw = window.localStorage.getItem(layoutStorageKey(brandId));
      setLayout(mergeSavedLayout(raw ? JSON.parse(raw) : null));
    } catch {
      // Storage blocked or the saved text isn't JSON: use the default.
      setLayout(mergeSavedLayout(null));
    }
  }, [brandId]);

  /** Keep a layout and write it down (called when a drag or resize ends). */
  const save = useCallback(
    (next: TileRect[]) => {
      setLayout(next);
      if (!brandId) return;
      try {
        window.localStorage.setItem(layoutStorageKey(brandId), JSON.stringify(toSavedLayout(next)));
      } catch {
        // Storage full or blocked: the layout still holds for this visit.
      }
    },
    [brandId],
  );

  /** Back to the default arrangement and forget the saved one. */
  const reset = useCallback(() => {
    setLayout(mergeSavedLayout(null));
    if (!brandId) return;
    try {
      window.localStorage.removeItem(layoutStorageKey(brandId));
    } catch {
      // Nothing saved that we could clear.
    }
  }, [brandId]);

  return { layout, save, reset };
}
