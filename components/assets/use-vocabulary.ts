"use client";

import { useQuery } from "@tanstack/react-query";

/** The brand's fixed tag list, grouped (GET /api/assets/tag-vocabulary). Empty groups until it loads. */
export function useVocabulary(brandId: string | undefined) {
  const q = useQuery({
    queryKey: ["assets", "tag-vocabulary", brandId],
    enabled: Boolean(brandId),
    staleTime: 10 * 60_000,
    queryFn: async (): Promise<{ groups: Record<string, string[]>; meanings: Record<string, string> }> => {
      const res = await fetch(`/api/assets/tag-vocabulary?brandId=${brandId}`);
      if (!res.ok) throw new Error("Could not load the tag list.");
      const d = (await res.json()) as { groups?: Record<string, string[]>; meanings?: Record<string, string> };
      return { groups: d.groups ?? {}, meanings: d.meanings ?? {} };
    },
  });
  return { groups: q.data?.groups ?? NONE, meanings: q.data?.meanings ?? NONE_MEANINGS, loaded: q.isSuccess };
}

const NONE: Record<string, string[]> = {};
const NONE_MEANINGS: Record<string, string> = {};
