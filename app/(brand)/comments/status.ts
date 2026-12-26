import type { CommentReplyActivity, ReplyStatus } from "@/lib/comment-replies/types";

export const STATUS_LABELS: Record<ReplyStatus, string> = {
  pending: "Reading",
  drafted: "Waiting for you",
  held: "Needs a person",
  queued: "Sending soon",
  sent: "Sent",
  skipped: "Skipped",
  failed: "Could not send",
};

/** Splits the comments into the ones a person has to act on and the rest, each newest first. */
export function groupActivity(activity: CommentReplyActivity[]): { waiting: CommentReplyActivity[]; earlier: CommentReplyActivity[] } {
  const newest = [...activity].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const waits = (a: CommentReplyActivity) => a.status === "drafted" || a.status === "held";
  return { waiting: newest.filter(waits), earlier: newest.filter((a) => !waits(a)) };
}
