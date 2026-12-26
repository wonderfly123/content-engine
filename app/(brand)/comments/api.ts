import type {
  CommentRepliesChange,
  CommentRepliesResponse,
  CommentReplyAction,
  CommentReplyActivity,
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
export async function commentRepliesRequest(brandId: string, change?: CommentRepliesChange): Promise<CommentRepliesResponse> {
  const res = await fetch(base(brandId), change ? json("PUT", change) : { cache: "no-store" });
  return read<CommentRepliesResponse>(res, "settings");
}

/** Sends or dismisses one reply. */
export async function replyRequest(brandId: string, replyId: string, action: CommentReplyAction): Promise<CommentReplyActivity> {
  const res = await fetch(`${base(brandId)}/${encodeURIComponent(replyId)}`, json("POST", action));
  return (await read<{ activity: CommentReplyActivity }>(res, "activity")).activity;
}
