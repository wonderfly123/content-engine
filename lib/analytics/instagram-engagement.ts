/**
 * Read-only Instagram Graph calls for the connector's engagement tools: the comments on the brand's
 * own posts, the posts that tag the brand, and the brand's direct message conversations. Kept apart from lib/publishing on purpose: nothing in
 * this file can post, schedule, reply or change anything on Instagram.
 */
const GRAPH_VERSION = "v21.0";
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;

export class InstagramReadError extends Error {
  constructor(
    message: string,
    public readonly code: "oauth_exception" | "rate_limit" | "http_error" | "parse_error",
    public readonly status?: number,
  ) {
    super(message);
    this.name = "InstagramReadError";
  }
}

async function graphCall<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const text = await res.text();
  let parsed: { error?: { type?: string; message?: string } };
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    throw new InstagramReadError(`Instagram sent an unreadable answer (HTTP ${res.status})`, "parse_error", res.status);
  }
  if (!res.ok || parsed.error) {
    const err = parsed.error;
    if (res.status === 429) throw new InstagramReadError(err?.message ?? "Rate limited", "rate_limit", res.status);
    if (err?.type === "OAuthException" || res.status === 401) throw new InstagramReadError(err?.message ?? `OAuthException (HTTP ${res.status})`, "oauth_exception", res.status);
    throw new InstagramReadError(err?.message ?? `Graph HTTP ${res.status}`, "http_error", res.status);
  }
  return parsed as T;
}

function withParams(path: string, params: Record<string, string>): string {
  const url = new URL(`${GRAPH}/${path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

export interface InstagramComment {
  id: string;
  username: string;
  text: string;
  timestamp: string;
  likeCount: number;
  replies: Array<{ id: string; username: string; text: string; timestamp: string }>;
}

interface RawComment {
  id: string;
  username?: string;
  text?: string;
  timestamp?: string;
  like_count?: number;
  replies?: { data?: RawComment[] };
}

/**
 * The top-level comments on one of the account's own posts, newest first, each with its replies.
 * Needs the instagram_manage_comments permission; without it Instagram answers with an error.
 */
export async function listInstagramComments(args: { mediaId: string; accessToken: string; maxItems?: number }): Promise<InstagramComment[]> {
  const max = args.maxItems ?? 100;
  const out: InstagramComment[] = [];
  let url: string | undefined = withParams(`/${args.mediaId}/comments`, {
    fields: "id,username,text,timestamp,like_count,replies{id,username,text,timestamp}",
    limit: "50",
    access_token: args.accessToken,
  });
  while (url && out.length < max) {
    const page: { data?: RawComment[]; paging?: { next?: string } } = await graphCall(url);
    for (const c of page.data ?? []) {
      out.push({
        id: c.id,
        username: c.username ?? "",
        text: c.text ?? "",
        timestamp: c.timestamp ?? "",
        likeCount: c.like_count ?? 0,
        replies: (c.replies?.data ?? []).map((r) => ({ id: r.id, username: r.username ?? "", text: r.text ?? "", timestamp: r.timestamp ?? "" })),
      });
    }
    url = page.paging?.next;
  }
  return out.slice(0, max);
}

export interface InstagramMediaCommentCount {
  id: string;
  caption: string;
  permalink: string;
  timestamp: string;
  commentsCount: number;
}

/** The account's newest posts (one page, stories left out) with how many comments each has. */
export async function listInstagramMediaCommentCounts(args: { accountId: string; accessToken: string; limit?: number }): Promise<InstagramMediaCommentCount[]> {
  const page: { data?: Array<Record<string, string> & { comments_count?: number }> } = await graphCall(
    withParams(`/${args.accountId}/media`, {
      fields: "id,caption,permalink,timestamp,comments_count,media_product_type",
      limit: String(Math.min(100, args.limit ?? 50)),
      access_token: args.accessToken,
    }),
  );
  return (page.data ?? [])
    .filter((m) => m.media_product_type !== "STORY")
    .map((m) => ({ id: m.id, caption: m.caption ?? "", permalink: m.permalink ?? "", timestamp: m.timestamp ?? "", commentsCount: Number(m.comments_count ?? 0) }));
}

export interface InstagramTaggedMedia {
  id: string;
  username: string;
  caption: string;
  permalink: string;
  timestamp: string;
  mediaType: string;
  likeCount: number | null;
  commentsCount: number | null;
}

/**
 * Posts by other accounts that tag this account in the photo or video, newest first (one page).
 * Stories and caption-only @mentions are not included: Instagram does not list them.
 */
export async function listInstagramTaggedMedia(args: { accountId: string; accessToken: string; limit?: number }): Promise<InstagramTaggedMedia[]> {
  const page: { data?: Array<Record<string, string> & { like_count?: number; comments_count?: number }> } = await graphCall(
    withParams(`/${args.accountId}/tags`, {
      fields: "id,username,caption,permalink,timestamp,media_type,like_count,comments_count",
      limit: String(Math.min(50, args.limit ?? 25)),
      access_token: args.accessToken,
    }),
  );
  return (page.data ?? []).map((m) => ({
    id: m.id,
    username: m.username ?? "",
    caption: m.caption ?? "",
    permalink: m.permalink ?? "",
    timestamp: m.timestamp ?? "",
    mediaType: m.media_type ?? "",
    likeCount: typeof m.like_count === "number" ? m.like_count : null,
    commentsCount: typeof m.comments_count === "number" ? m.comments_count : null,
  }));
}

export interface InstagramConversation {
  id: string;
  updatedTime: string;
  /** The other people in the conversation (the brand's own account left out). */
  participants: Array<{ id: string; username: string }>;
  /** Newest first. */
  messages: Array<{ id: string; fromUsername: string; fromId: string; fromUs: boolean; text: string; createdTime: string }>;
}

interface RawParty {
  id?: string;
  username?: string;
}
interface RawConversation {
  id: string;
  updated_time?: string;
  participants?: { data?: RawParty[] };
  messages?: { data?: Array<{ id: string; created_time?: string; from?: RawParty; message?: string }> };
}

/**
 * The brand's Instagram direct message conversations, most recently active first (one page), each
 * with its newest messages. Read only. Asked through the Facebook Page the Instagram account is
 * linked to, with the Page's token. Needs the instagram_manage_messages permission. Instagram only
 * lists the main inbox: message requests that were never accepted are not included.
 */
export async function listInstagramConversations(args: {
  pageId: string;
  igAccountId: string;
  accessToken: string;
  limit?: number;
  messagesPerConversation?: number;
}): Promise<InstagramConversation[]> {
  const perConversation = Math.min(20, Math.max(1, args.messagesPerConversation ?? 5));
  const page: { data?: RawConversation[] } = await graphCall(
    withParams(`/${args.pageId}/conversations`, {
      platform: "instagram",
      fields: `id,updated_time,participants,messages.limit(${perConversation}){id,created_time,from,message}`,
      limit: String(Math.min(50, args.limit ?? 20)),
      access_token: args.accessToken,
    }),
  );
  return (page.data ?? []).map((c) => ({
    id: c.id,
    updatedTime: c.updated_time ?? "",
    participants: (c.participants?.data ?? []).filter((p) => p.id !== args.igAccountId).map((p) => ({ id: p.id ?? "", username: p.username ?? "" })),
    messages: (c.messages?.data ?? []).map((m) => ({
      id: m.id,
      fromUsername: m.from?.username ?? "",
      fromId: m.from?.id ?? "",
      fromUs: m.from?.id === args.igAccountId,
      text: m.message ?? "",
      createdTime: m.created_time ?? "",
    })),
  }));
}
