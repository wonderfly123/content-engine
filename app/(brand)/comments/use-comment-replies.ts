"use client";

import { useQuery } from "@tanstack/react-query";
import { brandHasComments, useBrandStore } from "@/lib/stores/brand-store";
import { commentRepliesRequest } from "./api";
import { groupActivity } from "./status";

export const commentRepliesKey = (brandId: string | undefined) => ["comment-replies", brandId];

/** A brand's comment reply settings and recent comments. `poll` refetches every 30 seconds while the browser tab is visible. */
export function useCommentReplies(brandId: string | undefined, { enabled = true, poll = false } = {}) {
  return useQuery({
    queryKey: commentRepliesKey(brandId),
    queryFn: () => commentRepliesRequest(brandId!),
    enabled: Boolean(brandId) && enabled,
    refetchInterval: poll ? 30_000 : false,
  });
}

/** For the navigation: whether the active brand has Comments, and how many are waiting for a person. */
export function useCommentsNav(): { shown: boolean; waiting: number } {
  const brandId = useBrandStore((s) => s.active?.id);
  const shown = useBrandStore((s) => brandHasComments(s.active));
  const { data } = useCommentReplies(brandId, { enabled: shown, poll: true });
  return { shown, waiting: shown && data ? groupActivity(data.activity).waiting.length : 0 };
}
