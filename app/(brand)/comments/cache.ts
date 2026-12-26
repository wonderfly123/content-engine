/**
 * The cached comments are pages (useCommentReplies): the first also carries the settings and counts, later ones only
 * older comments. These read and change that shape.
 */
import type { InfiniteData } from "@tanstack/react-query";
import type { CommentRepliesPage, CommentRepliesResponse, CommentReplyActivity } from "@/lib/comment-replies/types";

export type CommentPages = InfiniteData<CommentRepliesPage, string | null>;

export const firstPage = (data: CommentPages): CommentRepliesResponse => data.pages[0] as CommentRepliesResponse;

/** The pages as one list, for the screens. */
export function mergePages(data: CommentPages): CommentRepliesResponse {
  const seen = new Map<string, CommentReplyActivity>();
  for (const page of data.pages) for (const item of page.activity) if (!seen.has(item.id)) seen.set(item.id, item);
  return { ...firstPage(data), activity: [...seen.values()], nextCursor: data.pages.at(-1)?.nextCursor ?? null };
}

/** After a settings change: the new settings and counts, with the loaded comments left where they are. */
export function withSaved(data: CommentPages, saved: CommentRepliesResponse): CommentPages {
  const [first, ...rest] = data.pages;
  return { ...data, pages: [{ ...saved, activity: first!.activity, nextCursor: first!.nextCursor }, ...rest] };
}

export function withSettings(data: CommentPages, change: Partial<CommentRepliesResponse["settings"]>): CommentPages {
  const [, ...rest] = data.pages;
  const first = firstPage(data);
  const next: CommentRepliesResponse = { ...first, settings: { ...first.settings, ...change } };
  return { ...data, pages: [next, ...rest] };
}

/** One comment replaced, on whichever page it is. */
export function withRow(data: CommentPages, next: CommentReplyActivity): CommentPages {
  return { ...data, pages: data.pages.map((page) => ({ ...page, activity: page.activity.map((a) => (a.id === next.id ? next : a)) })) };
}

export const firstPageOnly = (data: CommentPages): CommentPages => ({ pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) });
