"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { brandHasComments, useBrandStore } from "@/lib/stores/brand-store";
import type { CommentRepliesPage } from "@/lib/comment-replies/types";
import { commentRepliesPage, commentRepliesRequest } from "./api";
import { mergePages } from "./cache";
import { pinnedComment } from "./pinned";

export const commentRepliesKey = (brandId: string | undefined) => ["comment-replies", brandId];

/**
 * A brand's comment reply settings, counts and comments, a page at a time (`fetchNextPage`). `poll` refetches every
 * loaded page every 30 seconds while the browser tab is visible.
 */
export function useCommentReplies(brandId: string | undefined, { enabled = true, poll = false } = {}) {
  return useInfiniteQuery({
    queryKey: commentRepliesKey(brandId),
    queryFn: ({ pageParam }): Promise<CommentRepliesPage> => (pageParam ? commentRepliesPage(brandId!, pageParam) : commentRepliesRequest(brandId!, undefined, pinnedComment(brandId!))),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    select: mergePages,
    enabled: Boolean(brandId) && enabled,
    refetchInterval: poll ? 30_000 : false,
  });
}

/** For the navigation: whether the active brand has Comments, and how many are waiting for a person. */
export function useCommentsNav(): { shown: boolean; waiting: number } {
  const brandId = useBrandStore((s) => s.active?.id);
  const shown = useBrandStore((s) => brandHasComments(s.active));
  const { data } = useCommentReplies(brandId, { enabled: shown, poll: true });
  return { shown, waiting: shown && data ? data.waiting : 0 };
}
