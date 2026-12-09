/**
 * Optimistic Accept on Review and edit: the moment Accept is pressed the cut is treated as accepted and being finished
 * (`finishing`), so it leaves the list at once while the request (saving the caption, uploading a take, the accept call)
 * runs. The refs live here, outside React Query's cache, so a list refetch that lands before the server has the accept
 * cannot bring the cut back. On failure the ref is dropped and the cut shows again.
 */
import { useSyncExternalStore } from "react";
import { inFirstReview } from "./review-lists";
import type { ReelCutView } from "./stores/types";

const pending = new Set<string>();
let snapshot: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function changed(): void {
  snapshot = new Set(pending);
  for (const l of listeners) l();
}

export function markAccepting(ref: string): void {
  pending.add(ref);
  changed();
}

export function clearAccepting(ref: string): void {
  if (pending.delete(ref)) changed();
}

/** The refs whose Accept is in flight, re-rendering when they change. */
export function usePendingAccepts(): ReadonlySet<string> {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => snapshot,
    () => snapshot,
  );
}

/** Pure: the cuts with an in-flight Accept shown as accepted and being finished (only while still in the first review). */
export function withPendingAccepts<T extends Pick<ReelCutView, "ref" | "stage" | "finishing">>(cuts: readonly T[], refs: ReadonlySet<string>): T[] {
  if (refs.size === 0) return [...cuts];
  return cuts.map((c) => (refs.has(c.ref) && inFirstReview(c) && !c.finishing ? { ...c, finishing: true } : c));
}
