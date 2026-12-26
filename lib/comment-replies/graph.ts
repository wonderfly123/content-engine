/**
 * The Instagram Graph calls behind comment replies: the one that posts a reply, and the two reads made just before.
 * Kept apart from lib/analytics/instagram-engagement.ts, which stays read only. No token or request URL is ever put in
 * an error message or a log.
 */
import { id as graphId } from "@/lib/instagram-messages/parse-changes";

const GRAPH = "https://graph.facebook.com/v21.0";
const TIMEOUT_MS = 10_000;

/** auth: permission missing or sign-in expired. gone: the comment (or post) no longer exists. */
export type GraphFailure = "auth" | "rate_limit" | "gone" | "other";

export class InstagramReplyError extends Error {
  constructor(
    message: string,
    public readonly kind: GraphFailure,
  ) {
    super(message);
    this.name = "InstagramReplyError";
  }
}

const RATE_CODES = [4, 17, 32, 613];

function failureOf(status: number, error: { code?: number; type?: string; message?: string } | undefined): GraphFailure {
  const code = error?.code ?? 0;
  if (status === 429 || RATE_CODES.includes(code)) return "rate_limit";
  // Before the OAuthException check: Meta uses that type for a missing object too.
  if (code === 100 || status === 404 || /does not exist/i.test(error?.message ?? "")) return "gone";
  if (code === 190 || code === 10 || (code >= 200 && code < 300) || status === 401 || status === 403 || error?.type === "OAuthException") return "auth";
  return "other";
}

const MESSAGES: Record<GraphFailure, string> = {
  auth: "Instagram refused: the connection has expired or lacks the comments permission. Reconnect Instagram in Settings > Social accounts.",
  rate_limit: "Instagram is rate limiting this account.",
  gone: "The comment was deleted.",
  other: "Instagram did not accept the request.",
};

function checkedId(value: string): string {
  if (!graphId.safeParse(value).success) throw new InstagramReplyError(MESSAGES.gone, "gone");
  return value;
}

async function call<T>(url: string, init: RequestInit = {}): Promise<T> {
  let status: number;
  let body: { error?: { code?: number; type?: string; message?: string } };
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = res.status;
    body = (await res.json()) as typeof body;
  } catch {
    throw new InstagramReplyError("Instagram could not be reached.", "other");
  }
  if (status >= 400 || body.error) {
    const kind = failureOf(status, body.error);
    throw new InstagramReplyError(MESSAGES[kind], kind);
  }
  return body as T;
}

const readUrl = (path: string, fields: string, accessToken: string): string =>
  `${GRAPH}/${path}?${new URLSearchParams({ fields, access_token: accessToken }).toString()}`;

/** Posts a reply under a comment. Returns the new reply's id. */
export async function sendCommentReply(args: { commentId: string; message: string; accessToken: string }): Promise<string> {
  const reply = await call<{ id?: string }>(`${GRAPH}/${checkedId(args.commentId)}/replies`, {
    method: "POST",
    body: new URLSearchParams({ message: args.message, access_token: args.accessToken }),
  });
  if (!reply.id) throw new InstagramReplyError(MESSAGES.other, "other");
  return reply.id;
}

export interface ThreadReply {
  id: string;
  username: string;
  fromId: string | null;
  text: string;
}

export interface CommentThread {
  id: string;
  username: string;
  fromId: string | null;
  text: string;
  replies: ThreadReply[];
}

interface RawComment {
  id: string;
  text?: string;
  username?: string;
  from?: { id?: string; username?: string };
  replies?: { data?: RawComment[] };
}

const shape = (c: RawComment): ThreadReply => ({ id: c.id, username: c.username ?? c.from?.username ?? "", fromId: c.from?.id ?? null, text: c.text ?? "" });

/** The comment as it is now, with the replies under it. */
export async function getCommentThread(args: { commentId: string; accessToken: string }): Promise<CommentThread> {
  const raw = await call<RawComment>(
    readUrl(checkedId(args.commentId), "id,text,username,timestamp,from{id,username},replies.limit(50){id,username,from{id,username},text}", args.accessToken),
  );
  return { ...shape(raw), replies: (raw.replies?.data ?? []).map(shape) };
}

export interface MediaContext {
  caption: string;
  permalink: string;
  mediaProductType: string;
  /** Whose post it is. */
  username: string;
}

export async function getMediaContext(args: { mediaId: string; accessToken: string }): Promise<MediaContext> {
  const raw = await call<{ caption?: string; permalink?: string; media_product_type?: string; username?: string }>(
    readUrl(checkedId(args.mediaId), "caption,permalink,media_product_type,username", args.accessToken),
  );
  return { caption: raw.caption ?? "", permalink: raw.permalink ?? "", mediaProductType: raw.media_product_type ?? "", username: raw.username ?? "" };
}
