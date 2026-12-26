/** The pure parts of following a link to one comment (?comment=<replyId>). */
import { isReplyId } from "@/lib/comment-replies/types";

export const COMMENT_PARAM = "comment";

export const commentTarget = (value: string | null): string | null => (isReplyId(value) ? value.toLowerCase() : null);

/** The page's address without the link's comment, so a refresh does not highlight it again. */
export function withoutComment(params: string): string {
  const next = new URLSearchParams(params);
  next.delete(COMMENT_PARAM);
  const rest = next.toString();
  return rest ? `/comments?${rest}` : "/comments";
}

/** show: the comment is loaded. load: ask for a longer first page. wait: still loading, or already asked. */
export function focusStep(target: string, loadedIds: string[] | undefined, asked: string | null): "show" | "load" | "wait" {
  if (!loadedIds) return "wait";
  if (loadedIds.includes(target)) return "show";
  return asked === target ? "wait" : "load";
}
