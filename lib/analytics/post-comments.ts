/**
 * The comments on one published post, for the website's Live comments card and the iPhone's post
 * screen. Instagram only: other platforms answer with an empty list. Read only. A refusal from
 * Instagram (or anything else going wrong there) is an empty list with a plain-words reason, never a
 * failed request.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { channelConnections } from "@/lib/db/schema";
import { InstagramReadError, listInstagramComments, type InstagramComment } from "@/lib/analytics/instagram-engagement";
import { META_COMMENTS_SCOPE } from "@/lib/connections/meta-scopes";
import { asksForComments, explainGraphError, missingCommentsReason } from "@/lib/mcp/tools/engagement";

/** The website polls once a minute; one post asks Instagram at most that often (per server instance). */
export const COMMENTS_CACHE_MS = 60_000;
const MAX_COMMENTS = 100;
const MAX_CACHED_POSTS = 500;

export interface CommentRow {
  id: string;
  username: string;
  text: string;
  /** ISO 8601. */
  at: string;
  likes: number;
  replies: Array<{ id: string; username: string; text: string; at: string }>;
}

export interface PostComments {
  comments: CommentRow[];
  /** Why the list is empty when it is not because nobody commented. */
  reason?: string;
}

export interface CommentedPost {
  id: string;
  brandId: string;
  /** The brand's organization: it decides whether the comments permission can be asked for. */
  workspaceId: string;
  channel: string;
  externalPostId: string | null;
}

/** Holds the answer while it is being fetched too, so two viewers make one Instagram call. */
const cache = new Map<string, { at: number; result: Promise<PostComments> }>();
export const clearCommentsCache = (): void => cache.clear();

/** Instagram writes times as "+0000", which not every client's date parser takes. */
const isoTime = (timestamp: string): string => {
  const t = Date.parse(timestamp);
  return Number.isFinite(t) ? new Date(t).toISOString() : "";
};

const toRow = (c: InstagramComment): CommentRow => ({
  id: c.id,
  username: c.username,
  text: c.text,
  at: isoTime(c.timestamp),
  likes: c.likeCount,
  replies: c.replies.map((r) => ({ id: r.id, username: r.username, text: r.text, at: isoTime(r.timestamp) })),
});

async function fetchComments(brandId: string, workspaceId: string, mediaId: string): Promise<PostComments> {
  const [conn] = await db
    .select()
    .from(channelConnections)
    .where(and(eq(channelConnections.brandId, brandId), eq(channelConnections.channel, "instagram")))
    .limit(1);
  if (!conn || conn.status !== "connected") return { comments: [], reason: "This brand has no connected Instagram account." };
  const scopes = conn.metaJson.scopes ?? [];
  try {
    const found = await listInstagramComments({ mediaId, accessToken: conn.accessToken, maxItems: MAX_COMMENTS });
    const comments = found.map(toRow).sort((a, b) => b.at.localeCompare(a.at));
    // Without the permission Instagram can answer with an empty list instead of an error.
    if (!comments.length && !scopes.includes(META_COMMENTS_SCOPE)) return { comments, reason: missingCommentsReason(asksForComments(workspaceId)) };
    return { comments };
  } catch (err) {
    // The message only: a request URL carries the access token and must not reach the log.
    console.error(`[comments] media=${mediaId}: ${err instanceof Error ? err.message : "unknown error"}`);
    const reason = err instanceof InstagramReadError ? explainGraphError(err, scopes, asksForComments(workspaceId)).error : "Instagram could not be reached. Try again in a minute.";
    return { comments: [], reason };
  }
}

/** The caller must already have checked that the person may see this post. */
export async function getPostComments(post: CommentedPost): Promise<PostComments> {
  if (post.channel !== "instagram") return { comments: [], reason: "Comments can only be shown for Instagram posts." };
  if (!post.externalPostId) return { comments: [], reason: "This post has not been published yet." };

  const now = Date.now();
  const key = `${post.id}:${post.externalPostId}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < COMMENTS_CACHE_MS) return hit.result;

  if (cache.size >= MAX_CACHED_POSTS) {
    for (const [k, v] of cache) if (now - v.at >= COMMENTS_CACHE_MS) cache.delete(k);
    if (cache.size >= MAX_CACHED_POSTS) cache.clear();
  }
  const result = fetchComments(post.brandId, post.workspaceId, post.externalPostId);
  cache.set(key, { at: now, result });
  result.catch(() => cache.delete(key));
  return result;
}
