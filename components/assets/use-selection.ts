"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { addIds, rangeIds, toggleId } from "./selection";

/**
 * The library's selected ids. Cleared when `resetKey` (the filter query) changes, because a selection made under
 * other filters is no longer what the person sees. It survives loading more pages.
 */
export function useSelection(orderedIds: readonly string[], resetKey: string) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);

  useEffect(() => {
    setSelected(new Set());
    anchor.current = null;
  }, [resetKey]);

  const select = useCallback(
    (id: string, shift: boolean) => {
      setSelected((cur) => (shift && anchor.current ? addIds(cur, rangeIds(orderedIds, anchor.current, id)) : toggleId(cur, id)));
      anchor.current = id;
    },
    [orderedIds],
  );
  const selectAll = useCallback(() => setSelected(new Set(orderedIds)), [orderedIds]);
  const clear = useCallback(() => {
    setSelected(new Set());
    anchor.current = null;
  }, []);
  return { selected, select, selectAll, clear };
}
