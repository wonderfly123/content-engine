"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { autofill, type CollabSuggestion } from "@/lib/publishing/collab-suggestions";

/** A saved Instagram account as the "Collab with" field shows it. */
export interface CollabAccount {
  handle: string;
  displayName: string | null;
  pictureUrl: string | null;
  followers: number | null;
}

export const collabSuggestionsKey = (ref: string) => ["collab", "suggestions", ref] as const;

export function useCollabSuggestions(ref: string) {
  return useQuery({
    queryKey: collabSuggestionsKey(ref),
    staleTime: 60_000,
    queryFn: async (): Promise<CollabSuggestion[]> => {
      const res = await fetch(`/api/reels/collab/suggestions?ref=${encodeURIComponent(ref)}`);
      if (!res.ok) return [];
      return ((await res.json()) as { suggestions?: CollabSuggestion[] }).suggestions ?? [];
    },
  });
}

export interface CollabField {
  /** The usernames in the field, clean, in order (at most 3). */
  names: string[];
  /** The person's own change: marks the field as chosen (even when they empty it). */
  setNames: (next: string[]) => void;
  suggestions: CollabSuggestion[];
  /**
   * Whether the field's list is a choice to save: the person changed it, or the cut already had one (a list or []).
   * False for an untouched field with nothing filled in: nothing is sent, so the cut stays "never chosen".
   */
  chosen: boolean;
}

/**
 * State of the "Collab with" field in Final review. A cut that never had collaborators chosen (`collaborators` unset)
 * starts with the first 3 suggestions once they arrive, only in this field: nothing is saved or invited until the post is
 * approved or saved. A saved list, including an empty one, is never overwritten.
 */
export function useCollabField(cut: { ref: string; collaborators?: string[] | null }): CollabField {
  const suggestions = useCollabSuggestions(cut.ref);
  const [names, setList] = useState<string[]>(() => [...(cut.collaborators ?? [])]);
  const [touched, setTouched] = useState(false);
  const filled = useRef(false);
  const list = suggestions.data;
  useEffect(() => {
    if (filled.current || touched || !list) return;
    filled.current = true;
    const start = autofill(cut.collaborators, list);
    if (cut.collaborators == null && start.length > 0) setList(start);
  }, [list, touched, cut.collaborators]);
  const setNames = useCallback((next: string[]) => {
    setTouched(true);
    setList(next);
  }, []);
  return { names, setNames, suggestions: list ?? [], chosen: touched || cut.collaborators != null || names.length > 0 };
}
