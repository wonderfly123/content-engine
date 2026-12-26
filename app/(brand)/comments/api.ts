import type {
  CommentRepliesChange,
  CommentRepliesPage,
  CommentRepliesResponse,
  CommentReplyAction,
  CommentReplyActivity,
  CommentReplyBulkAction,
  CommentReplyBulkResponse,
} from "@/lib/comment-replies/types";

const base = (brandId: string) => `/api/brands/${encodeURIComponent(brandId)}/comment-replies`;

const json = (method: "PUT" | "POST", body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function read<T>(res: Response, key: keyof T): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok || body[key] === undefined) throw new Error(body.error ?? "Something went wrong. Try again in a moment.");
  return body;
}

/** The brand's settings and recent comments (GET), or the same after one change (PUT). */
export async function commentRepliesRequest(brandId: string, change?: CommentRepliesChange, through?: string): Promise<CommentRepliesResponse> {
  const url = through ? `${base(brandId)}?through=${encodeURIComponent(through)}` : base(brandId);
  const res = await fetch(url, change ? json("PUT", change) : { cache: "no-store" });
  return read<CommentRepliesResponse>(res, "settings");
}

/** The older comments after a page's nextCursor. */
export async function commentRepliesPage(brandId: string, cursor: string): Promise<CommentRepliesPage> {
  const res = await fetch(`${base(brandId)}?cursor=${encodeURIComponent(cursor)}`, { cache: "no-store" });
  return read<CommentRepliesPage>(res, "activity");
}

/** Posts several drafted replies. */
export async function bulkReplyRequest(brandId: string, action: CommentReplyBulkAction): Promise<CommentReplyBulkResponse> {
  const res = await fetch(`${base(brandId)}/bulk`, json("POST", action));
  return read<CommentReplyBulkResponse>(res, "results");
}

/** Sends or dismisses one reply. */
export async function replyRequest(brandId: string, replyId: string, action: CommentReplyAction): Promise<CommentReplyActivity> {
  const res = await fetch(`${base(brandId)}/${encodeURIComponent(replyId)}`, json("POST", action));
  return (await read<{ activity: CommentReplyActivity }>(res, "activity")).activity;
}
