/**
 * The `entry[].changes[]` items Meta pushes for the fields we subscribe to (comments, mentions, story_insights),
 * turned into the events we store. Pure: no database, no network.
 */
import { z } from "zod";

export interface InstagramCommentEvent {
  /** The brand's Instagram account id (`entry.id`). */
  igAccountId: string;
  commentId: string;
  mediaId: string | null;
  mediaProductType: string | null;
  /** Only on replies. */
  parentCommentId: string | null;
  fromId: string | null;
  fromUsername: string | null;
  text: string;
  fromUs: boolean;
  receivedAt: Date;
}

export interface InstagramMentionEvent {
  igAccountId: string;
  mediaId: string;
  /** Null when the mention is in the media's caption rather than in a comment. */
  commentId: string | null;
  receivedAt: Date;
}

export interface InstagramStoryInsightEvent {
  igAccountId: string;
  mediaId: string;
  impressions: number | null;
  reach: number | null;
  tapsForward: number | null;
  tapsBack: number | null;
  exits: number | null;
  replies: number | null;
  receivedAt: Date;
}

export interface InstagramChangeEvents {
  comments: InstagramCommentEvent[];
  mentions: InstagramMentionEvent[];
  stories: InstagramStoryInsightEvent[];
}

const MAX_TEXT = 5000;

/** Ids go into a Graph URL later, so only id characters are accepted. */
export const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** Postgres text cannot hold NUL. */
export const cleanText = (text: string): string => text.replaceAll("\u0000", "");

const optionalId = id.optional().catch(undefined);
const optionalLabel = z.string().max(100).optional().catch(undefined);
const count = z.number().int().min(0).max(2_147_483_647).optional().catch(undefined);

const change = z.object({ field: z.string(), value: z.unknown() });
const comment = z.object({
  id,
  text: z.string().optional().catch(undefined),
  from: z.object({ id: optionalId, username: optionalLabel }).optional().catch(undefined),
  media: z.object({ id: optionalId, media_product_type: optionalLabel }).optional().catch(undefined),
  parent_id: optionalId,
});
const mention = z.object({ media_id: id, comment_id: optionalId });
const storyInsight = z.object({ media_id: id, impressions: count, reach: count, taps_forward: count, taps_back: count, exits: count, replies: count });

/** Adds one change to `out`; false when its field is not one we keep or its value is unreadable. */
export function readChange(raw: unknown, igAccountId: string, receivedAt: Date, out: InstagramChangeEvents): boolean {
  const parsed = change.safeParse(raw);
  if (!parsed.success) return false;
  const { field, value } = parsed.data;
  if (field === "comments") {
    const c = comment.safeParse(value);
    if (!c.success) return false;
    const { from, media } = c.data;
    out.comments.push({
      igAccountId,
      commentId: c.data.id,
      mediaId: media?.id ?? null,
      mediaProductType: media?.media_product_type == null ? null : cleanText(media.media_product_type),
      parentCommentId: c.data.parent_id ?? null,
      fromId: from?.id ?? null,
      fromUsername: from?.username == null ? null : cleanText(from.username),
      text: cleanText(c.data.text ?? "").slice(0, MAX_TEXT),
      fromUs: from?.id === igAccountId,
      receivedAt,
    });
    return true;
  }
  if (field === "mentions") {
    const m = mention.safeParse(value);
    if (!m.success) return false;
    out.mentions.push({ igAccountId, mediaId: m.data.media_id, commentId: m.data.comment_id ?? null, receivedAt });
    return true;
  }
  if (field === "story_insights") {
    const s = storyInsight.safeParse(value);
    if (!s.success) return false;
    const v = s.data;
    out.stories.push({
      igAccountId,
      mediaId: v.media_id,
      impressions: v.impressions ?? null,
      reach: v.reach ?? null,
      tapsForward: v.taps_forward ?? null,
      tapsBack: v.taps_back ?? null,
      exits: v.exits ?? null,
      replies: v.replies ?? null,
      receivedAt,
    });
    return true;
  }
  return false;
}
