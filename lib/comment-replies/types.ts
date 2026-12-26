/**
 * Comment replies: Nekter answering the comments people leave on a brand's Instagram posts, in the brand's voice.
 * The shapes the server and the Settings screen share. Safe to import from the browser.
 *
 * Off for a brand until a brand admin turns it on (Settings > Comment replies). The switch and the way the brand
 * answers live in the brand's settings JSON (`commentReplies`); each comment's outcome is one row of
 * `instagram_comment_replies` (lib/db/schema-comment-replies.ts).
 */

/** auto: Nekter posts the reply itself. review: it writes a draft and a brand admin sends it. */
export const REPLY_MODES = ["auto", "review"] as const;
export type ReplyMode = (typeof REPLY_MODES)[number];

export const MAX_GUIDANCE = 2000;
/** Instagram allows far more; a reply to a comment should be short. */
export const MAX_REPLY = 300;
/** Comments in one page of the activity list. */
export const REPLY_PAGE_SIZE = 50;
/** The most replies one bulk send request posts. */
export const BULK_MAX = 100;
/** The most comments a first page stretches to so a linked comment is on it (`?through=`). */
export const THROUGH_MAX = 500;
/** How many waiting comments an alert lists, and how much of each. */
export const PREVIEW_COUNT = 5;
export const PREVIEW_CHARS = 120;

export const isReplyId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/** One waiting comment as the alert about it shows it. */
export interface WaitingCommentPreview {
  id: string;
  username: string;
  /** The start of the comment, at most PREVIEW_CHARS characters. */
  text: string;
  status: "drafted" | "held";
}

/** What a brand admin sets. */
export interface CommentReplySettings {
  enabled: boolean;
  mode: ReplyMode;
  /** How this brand answers, in the admin's own words. Used with the brand's persona and voice. */
  guidance: string;
}

/** `brands.settings_json.commentReplies` as stored. */
export interface StoredCommentReplySettings extends Partial<CommentReplySettings> {
  /** ISO time the switch was last turned on. Comments received before it are never answered. */
  enabledAt?: string;
}

export const DEFAULT_COMMENT_REPLY_SETTINGS: CommentReplySettings = { enabled: false, mode: "review", guidance: "" };

/** Reads the stored settings; anything missing or unreadable falls back to off, review, no guidance. */
export function commentReplySettings(stored: unknown): CommentReplySettings & { enabledAt: string | null } {
  const s = (stored && typeof stored === "object" ? stored : {}) as StoredCommentReplySettings;
  return {
    enabled: s.enabled === true,
    mode: s.mode === "auto" ? "auto" : "review",
    guidance: typeof s.guidance === "string" ? s.guidance.slice(0, MAX_GUIDANCE) : "",
    enabledAt: typeof s.enabledAt === "string" ? s.enabledAt : null,
  };
}

/**
 * Where one comment stands.
 *   pending  waiting for Nekter to read it
 *   drafted  a reply is written and waits for a brand admin (review mode)
 *   held     Nekter will not answer this one itself: a person should (a complaint, a question it has no facts for)
 *   queued   a reply is written and will be posted shortly (auto mode)
 *   sent     the reply is on Instagram
 *   skipped  nothing to answer (spam, a tag of a friend, already answered, too old), or a person dismissed it
 *   failed   Instagram refused the reply
 */
export const REPLY_STATUSES = ["pending", "drafted", "held", "queued", "sent", "skipped", "failed"] as const;
export type ReplyStatus = (typeof REPLY_STATUSES)[number];

/** One comment in the Settings activity list. */
export interface CommentReplyActivity {
  id: string;
  username: string;
  comment: string;
  /** The reply written or sent; null when there is none. */
  reply: string | null;
  status: ReplyStatus;
  /** A short plain-words reason for held, skipped and failed. */
  reason: string | null;
  /** The post on Instagram, when known. */
  postUrl: string | null;
  /** ISO 8601: when the comment arrived. */
  at: string;
}

/** One page of the activity list. GET /api/brands/[id]/comment-replies?cursor= answers only this. */
export interface CommentRepliesPage {
  /** Newest first, at most REPLY_PAGE_SIZE. */
  activity: CommentReplyActivity[];
  /** Pass as `?cursor=` for the next, older page; null when there is none. */
  nextCursor: string | null;
}

/** GET (first page) and PUT /api/brands/[id]/comment-replies. */
export interface CommentRepliesResponse extends CommentRepliesPage {
  settings: CommentReplySettings;
  /** Brand admin or above. */
  canEdit: boolean;
  /** Why replies cannot go out for this brand right now, in plain words; null when they can. */
  blocker: string | null;
  /** All the brand's comments waiting for a person (drafted or held), not only the loaded ones. */
  waiting: number;
  /** All the brand's drafted replies that are ready to send. */
  ready: number;
  /** ISO time `ready` was counted: pass it as `until` so "Send all" posts only those drafts. */
  asOf: string;
}

/**
 * POST /api/brands/[id]/comment-replies/bulk: post drafted replies as they stand, the named ones or all of them
 * (oldest comment first, at most BULK_MAX per call). Brand admins only.
 */
export type CommentReplyBulkAction = { action: "send"; ids: string[] } | { action: "send"; all: true; until?: string };

export interface CommentReplyBulkResult {
  id: string;
  status: "sent" | "failed" | "skipped";
  /** Plain words, for failed and skipped. */
  error?: string;
}

export interface CommentReplyBulkResponse {
  results: CommentReplyBulkResult[];
  sent: number;
  failed: number;
  skipped: number;
  /** Replies of this request not tried yet (with `all`: drafts still waiting). Call again until 0. */
  remaining: number;
}

/** PUT /api/brands/[id]/comment-replies. */
export type CommentRepliesChange = Partial<CommentReplySettings>;

/** POST /api/brands/[id]/comment-replies/[replyId]: send a drafted or held reply (optionally reworded), or dismiss it. Answers `{ activity: CommentReplyActivity }`. */
export type CommentReplyAction = { action: "send"; text?: string } | { action: "dismiss" };
