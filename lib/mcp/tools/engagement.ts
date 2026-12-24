/**
 * Engagement tools (read only): who commented on the brand's Instagram posts, which posts by
 * other accounts tag the brand, and the brand's direct message conversations. Unlike the analytics tools these ask Instagram directly on each
 * call, through the brand's own connection, and store nothing. They never reply, like, follow or
 * message: people do that.
 *
 * Comments and tags need the instagram_manage_comments permission on the brand's Instagram
 * connection, and direct messages need instagram_manage_messages (see lib/connections/meta-scopes.ts).
 * Without the permission a tool answers with a plain explanation. Direct messages are private, so
 * that tool is also limited to brand admins.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { atLeast } from "@/lib/auth/roles";
import { db } from "@/lib/db";
import { channelConnections, posts } from "@/lib/db/schema";
import {
  listInstagramComments,
  listInstagramConversations,
  listInstagramMediaCommentCounts,
  listInstagramTaggedMedia,
  InstagramReadError,
  type InstagramComment,
} from "@/lib/analytics/instagram-engagement";
import { META_COMMENTS_SCOPE, META_MESSAGES_SCOPE } from "@/lib/connections/meta-scopes";
import { defineTool } from "../registry";
import { clip, idArg, MAX_PAGE, openableUrl, requireBrandRecord } from "./helpers";

const DAY_MS = 86_400_000;
/** How many posts with comments one call reads, so a call stays a handful of Instagram requests. */
const MAX_POSTS_READ = 15;
const MAX_REPLIES = 5;

export const NEEDS_PERMISSION =
  "Instagram has not given Nekter permission to read comments for this brand. An admin needs to reconnect Instagram in Nekter (Settings, Channels) and approve the comments permission.";
const NOT_CONNECTED = "This brand has no connected Instagram account.";

export const NEEDS_MESSAGES_PERMISSION =
  "Instagram has not given Nekter permission to read direct messages for this brand. An admin needs to reconnect Instagram in Nekter (Settings, Channels) and approve the messages permission.";

interface IgConnection {
  accountId: string;
  pageId: string | null;
  accessToken: string;
  scopes: string[];
}

async function instagramConnection(brandId: string): Promise<IgConnection | null> {
  const [conn] = await db
    .select()
    .from(channelConnections)
    .where(and(eq(channelConnections.brandId, brandId), eq(channelConnections.channel, "instagram")))
    .limit(1);
  if (!conn || conn.status !== "connected") return null;
  const accountId = conn.metaJson.igBusinessId ?? conn.externalAccountId;
  if (!accountId) return null;
  return { accountId, pageId: conn.metaJson.fbPageId ?? null, accessToken: conn.accessToken, scopes: conn.metaJson.scopes ?? [] };
}

/** Turns an Instagram refusal into something a person can act on; anything else is rethrown. */
export function explainGraphError(err: unknown, scopes: string[], needs: { scope: string; message: string } = { scope: META_COMMENTS_SCOPE, message: NEEDS_PERMISSION }): { error: string } {
  if (err instanceof InstagramReadError) {
    if (err.code === "rate_limit") return { error: "Instagram is rate limiting this account. Try again in a few minutes." };
    if (!scopes.includes(needs.scope) || /permission|\(#10\)|\(#200\)/i.test(err.message)) return { error: needs.message };
    if (err.code === "oauth_exception") return { error: "The Instagram connection has expired. An admin needs to reconnect Instagram in Nekter." };
    return { error: `Instagram could not answer: ${clip(err.message, 200).text}` };
  }
  throw err;
}

/** One comment shaped for output: long text cut, at most a few replies, and the post it sits on. */
export function shapeComment(c: InstagramComment, post: { link: string | null; caption: string }) {
  const text = clip(c.text, 500);
  return {
    commentId: c.id,
    username: c.username,
    text: text.text,
    ...(text.truncated ? { textTruncated: true } : {}),
    at: c.timestamp,
    likes: c.likeCount,
    replyCount: c.replies.length,
    replies: c.replies.slice(0, MAX_REPLIES).map((r) => ({ username: r.username, text: clip(r.text, 300).text, at: r.timestamp })),
    postLink: post.link,
    postCaption: clip(post.caption, 120).text,
  };
}

const atOrAfter = (iso: string, sinceMs: number): boolean => {
  const t = Date.parse(iso);
  return Number.isFinite(t) && t >= sinceMs;
};

export const listComments = defineTool({
  name: "list_comments",
  title: "Comments on our posts",
  description:
    "Who commented on the brand's Instagram posts and what they said, newest first, with replies and the post's link. Give a postId for one post, or leave it out for comments from the last few days across recent posts. Read only: it never replies.",
  feature: "analytics",
  mode: "read",
  brandScoped: true,
  input: {
    postId: idArg("post").optional().describe("One post's id (from list_posts or list_post_performance). Leave out for recent comments across posts."),
    sinceDays: z.number().int().min(1).max(90).optional().describe("Only comments from this many days back (default 3). Ignored when postId is given."),
    limit: z.number().int().min(1).max(MAX_PAGE).optional().describe(`How many comments (default 30, at most ${MAX_PAGE}).`),
  },
  handler: async (args, ctx) => {
    const brandId = ctx.brand!.id;
    const limit = Math.min(MAX_PAGE, args.limit ?? 30);
    let onePost: { mediaId: string; link: string | null; caption: string } | null = null;
    if (args.postId) {
      await requireBrandRecord(ctx, posts, args.postId);
      const [row] = await db
        .select({ channel: posts.channel, externalPostId: posts.externalPostId, externalUrl: posts.externalUrl })
        .from(posts)
        .where(and(eq(posts.id, args.postId), eq(posts.brandId, brandId)))
        .limit(1);
      if (!row) return { error: "That post was not found." };
      if (row.channel !== "instagram" || !row.externalPostId) return { error: "That post is not a published Instagram post." };
      onePost = { mediaId: row.externalPostId, link: openableUrl(row.externalUrl), caption: "" };
    }
    const conn = await instagramConnection(brandId);
    if (!conn) return { error: NOT_CONNECTED };
    try {
      if (onePost) {
        const comments = await listInstagramComments({ mediaId: onePost.mediaId, accessToken: conn.accessToken, maxItems: limit + 1 });
        return { brand: ctx.brand!.slug, comments: comments.slice(0, limit).map((c) => shapeComment(c, onePost)), hasMore: comments.length > limit };
      }
      const sinceDays = args.sinceDays ?? 3;
      const sinceMs = Date.now() - sinceDays * DAY_MS;
      const media = (await listInstagramMediaCommentCounts({ accountId: conn.accountId, accessToken: conn.accessToken })).filter((m) => m.commentsCount > 0);
      const read = media.slice(0, MAX_POSTS_READ);
      const perPost = await Promise.all(
        read.map(async (m) => {
          const comments = await listInstagramComments({ mediaId: m.id, accessToken: conn.accessToken, maxItems: 50 });
          return comments
            .filter((c) => atOrAfter(c.timestamp, sinceMs) || c.replies.some((r) => atOrAfter(r.timestamp, sinceMs)))
            .map((c) => shapeComment(c, { link: openableUrl(m.permalink), caption: m.caption }));
        }),
      );
      const all = perPost.flat().sort((a, b) => b.at.localeCompare(a.at));
      return {
        brand: ctx.brand!.slug,
        sinceDays,
        postsChecked: read.length,
        ...(media.length > read.length ? { postsNotChecked: media.length - read.length } : {}),
        comments: all.slice(0, limit),
        hasMore: all.length > limit,
      };
    } catch (err) {
      return explainGraphError(err, conn.scopes);
    }
  },
});

export const listTaggedPosts = defineTool({
  name: "list_tagged_posts",
  title: "Posts that tag us",
  description:
    "Instagram posts by other accounts that tag the brand in the photo or video, newest first: who posted, the caption and the link. Stories and caption-only mentions are not included, because Instagram does not list them. Read only.",
  feature: "analytics",
  mode: "read",
  brandScoped: true,
  input: {
    sinceDays: z.number().int().min(1).max(365).optional().describe("Only posts from this many days back (default 30)."),
    limit: z.number().int().min(1).max(MAX_PAGE).optional().describe(`How many posts (default 25, at most ${MAX_PAGE}).`),
  },
  handler: async (args, ctx) => {
    const conn = await instagramConnection(ctx.brand!.id);
    if (!conn) return { error: NOT_CONNECTED };
    const limit = Math.min(MAX_PAGE, args.limit ?? 25);
    const sinceDays = args.sinceDays ?? 30;
    const sinceMs = Date.now() - sinceDays * DAY_MS;
    try {
      const tagged = await listInstagramTaggedMedia({ accountId: conn.accountId, accessToken: conn.accessToken, limit: MAX_PAGE });
      const recent = tagged.filter((m) => atOrAfter(m.timestamp, sinceMs));
      return {
        brand: ctx.brand!.slug,
        sinceDays,
        posts: recent.slice(0, limit).map((m) => {
          const caption = clip(m.caption, 400);
          return {
            username: m.username,
            link: openableUrl(m.permalink),
            at: m.timestamp,
            mediaType: m.mediaType,
            caption: caption.text,
            ...(caption.truncated ? { captionTruncated: true } : {}),
            likes: m.likeCount,
            comments: m.commentsCount,
          };
        }),
        hasMore: recent.length > limit,
      };
    } catch (err) {
      return explainGraphError(err, conn.scopes);
    }
  },
});

export const listDirectMessages = defineTool({
  name: "list_direct_messages",
  title: "Instagram direct messages",
  description:
    "The brand's Instagram direct message conversations, most recently active first: who it is with, the newest messages, who wrote last and when. Use it to see who replied and who is waiting for an answer. Read only: it never sends or replies. Brand admins only.",
  feature: "analytics",
  mode: "read",
  brandScoped: true,
  input: {
    sinceDays: z.number().int().min(1).max(90).optional().describe("Only conversations active in this many days (default 14)."),
    limit: z.number().int().min(1).max(MAX_PAGE).optional().describe(`How many conversations (default 20, at most ${MAX_PAGE}).`),
    messages: z.number().int().min(1).max(10).optional().describe("How many of the newest messages to show per conversation (default 3, at most 10)."),
  },
  handler: async (args, ctx) => {
    // Private messages: a read tool has no role floor of its own, so it is held to brand admins here.
    if (!atLeast(ctx.role, "brand_admin")) return { error: "Only a brand admin can read direct messages." };
    const conn = await instagramConnection(ctx.brand!.id);
    if (!conn) return { error: NOT_CONNECTED };
    if (!conn.pageId) return { error: "This brand's Instagram connection has no linked Facebook Page. An admin needs to reconnect Instagram in Nekter." };
    const limit = Math.min(MAX_PAGE, args.limit ?? 20);
    const sinceDays = args.sinceDays ?? 14;
    const sinceMs = Date.now() - sinceDays * DAY_MS;
    try {
      const all = await listInstagramConversations({ pageId: conn.pageId, igAccountId: conn.accountId, accessToken: conn.accessToken, limit: MAX_PAGE, messagesPerConversation: args.messages ?? 3 });
      const recent = all.filter((c) => atOrAfter(c.updatedTime, sinceMs));
      return {
        brand: ctx.brand!.slug,
        sinceDays,
        conversations: recent.slice(0, limit).map((c) => {
          const last = c.messages[0];
          return {
            with: c.participants.map((p) => p.username).filter(Boolean),
            lastActivityAt: c.updatedTime,
            lastMessageFrom: last ? (last.fromUs ? "us" : "them") : null,
            waitingOnUs: last ? !last.fromUs : null,
            messages: c.messages.map((m) => ({ from: m.fromUs ? "us" : m.fromUsername || "them", text: clip(m.text, 500).text, at: m.createdTime })),
          };
        }),
        hasMore: recent.length > limit,
        note: "Main inbox only. Message requests that were never accepted are not listed.",
      };
    } catch (err) {
      return explainGraphError(err, conn.scopes, { scope: META_MESSAGES_SCOPE, message: NEEDS_MESSAGES_PERMISSION });
    }
  },
});

export const engagementTools = [listComments, listTaggedPosts, listDirectMessages];
