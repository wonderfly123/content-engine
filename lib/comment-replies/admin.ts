/** What Settings > Comment replies reads, and a brand admin's Send and Dismiss. Server only; callers check access first. */
import { and, desc, eq, getTableColumns, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { instagramCommentReplies as replies, posts } from "@/lib/db/schema";
import { openableUrl } from "@/lib/mcp/tools/helpers";
import { instagramAccount } from "./account";
import { DISMISSED } from "./corrections";
import { ALREADY_ANSWERED, deliverReply, DELETED, updateReply, type ReplyRow } from "./send";
import { brandRow, instagramBlocker, replyBlocker, settingsOf } from "./settings";
import { isReplyId, MAX_REPLY, REPLY_PAGE_SIZE, THROUGH_MAX, type CommentRepliesPage, type CommentRepliesResponse, type CommentReplyActivity, type ReplyStatus } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIONABLE = ["drafted", "held", "failed"] as const;
const WITH_REASON: ReplyStatus[] = ["held", "skipped", "failed"];

export class ReplyActionError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 404 | 409,
  ) {
    super(message);
    this.name = "ReplyActionError";
  }
}

const publicStatus = (status: ReplyRow["status"]): ReplyStatus => (status === "deciding" ? "pending" : status === "sending" ? "queued" : status);

/** Links to the posts these comments sit on, by Instagram media id. */
async function postUrls(brandId: string, rows: ReplyRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((r) => (r.mediaId ? [r.mediaId] : [])))];
  if (!ids.length) return new Map();
  const found = await db
    .select({ id: posts.externalPostId, url: posts.externalUrl })
    .from(posts)
    .where(and(eq(posts.brandId, brandId), inArray(posts.externalPostId, ids), isNotNull(posts.externalUrl)));
  return new Map(found.flatMap((p) => (p.id && openableUrl(p.url) ? [[p.id, p.url!] as const] : [])));
}

async function toActivity(brandId: string, rows: ReplyRow[]): Promise<CommentReplyActivity[]> {
  const urls = await postUrls(brandId, rows);
  return rows.map((r) => {
    const status = publicStatus(r.status);
    return {
      id: r.id,
      username: r.fromUsername ?? "",
      comment: r.commentText,
      reply: r.replyText,
      status,
      reason: WITH_REASON.includes(status) ? r.reason : null,
      postUrl: (r.mediaId && urls.get(r.mediaId)) || null,
      at: r.commentAt.toISOString(),
    };
  });
}

/** A page's last row, to the microsecond: a Date would round the time and repeat or skip comments at a page edge. */
const CURSOR_AT = sql<string>`to_char(${replies.commentAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const encodeCursor = (at: string, id: string): string => Buffer.from(`${at}|${id}`).toString("base64url");

function decodeCursor(cursor: string): { at: string; id: string } {
  const [at = "", id = "", ...rest] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const time = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at) ? Date.parse(at) : NaN;
  // The round trip refuses dates like 30 February, which Date rolls over and Postgres rejects.
  const real = !Number.isNaN(time) && new Date(time).toISOString().slice(0, 19) === at.slice(0, 19);
  if (!real || !UUID.test(id) || rest.length) throw new ReplyActionError("That page of comments could not be found. Refresh and try again.", 400);
  return { at, id };
}

/** How many comments a first page needs so that this one is on it; the usual page when it is not the brand's. */
async function sizeThrough(brandId: string, replyId: string): Promise<number> {
  if (!isReplyId(replyId)) return REPLY_PAGE_SIZE;
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(replies)
    .where(
      and(
        eq(replies.brandId, brandId),
        sql`(${replies.commentAt}, ${replies.id}) >= (select r.comment_at, r.id from ${replies} r where r.id = ${replyId}::uuid and r.brand_id = ${brandId}::uuid)`,
      ),
    );
  return Math.min(Math.max(row?.n ?? 0, REPLY_PAGE_SIZE), THROUGH_MAX);
}

/** One page of the brand's comments, newest first; the id settles comments that arrived at the same moment. */
export async function listReplyActivity(brandId: string, cursor?: string | null, size: number = REPLY_PAGE_SIZE): Promise<CommentRepliesPage> {
  const after = cursor === undefined || cursor === null ? null : decodeCursor(cursor);
  const found = await db
    .select({ ...getTableColumns(replies), cursorAt: CURSOR_AT })
    .from(replies)
    .where(and(eq(replies.brandId, brandId), after ? sql`(${replies.commentAt}, ${replies.id}) < (${after.at}::timestamptz, ${after.id}::uuid)` : undefined))
    .orderBy(desc(replies.commentAt), desc(replies.id))
    .limit(size + 1);
  const rows = found.slice(0, size);
  const last = rows.at(-1);
  return { activity: await toActivity(brandId, rows), nextCursor: found.length > rows.length && last ? encodeCursor(last.cursorAt, last.id) : null };
}

/** A drafted reply with something to post: what bulk send may take. */
export const READY = sql`(${replies.status} = 'drafted' and btrim(${replies.replyText}) <> '')`;

async function replyCounts(brandId: string): Promise<{ waiting: number; ready: number }> {
  const [row] = await db
    .select({
      waiting: sql<number>`count(*) filter (where ${replies.status} in ('drafted', 'held'))`.mapWith(Number),
      ready: sql<number>`count(*) filter (where ${READY})`.mapWith(Number),
    })
    .from(replies)
    .where(eq(replies.brandId, brandId));
  return row!;
}

/** `through`: a comment a link points at, which the first page then reaches down to. */
export async function commentRepliesResponse(brandId: string, canEdit: boolean, through?: string | null): Promise<CommentRepliesResponse> {
  const brand = await brandRow(brandId);
  if (!brand) throw new ReplyActionError("Not found.", 404);
  const { enabled, mode, guidance } = settingsOf(brand);
  const asOf = new Date().toISOString();
  const [blocker, page, counts] = await Promise.all([replyBlocker(brand), (through ? sizeThrough(brandId, through) : Promise.resolve(REPLY_PAGE_SIZE)).then((size) => listReplyActivity(brandId, null, size)), replyCounts(brandId)]);
  return { settings: { enabled, mode, guidance }, canEdit, blocker, ...page, ...counts, asOf };
}

/** The brand's own row, in a status a person may act on. */
async function actionable(brandId: string, replyId: string): Promise<ReplyRow> {
  const [row] = UUID.test(replyId)
    ? await db
        .select()
        .from(replies)
        .where(and(eq(replies.id, replyId), eq(replies.brandId, brandId)))
        .limit(1)
    : [];
  if (!row) throw new ReplyActionError("Not found.", 404);
  if (!(ACTIONABLE as readonly string[]).includes(row.status)) throw new ReplyActionError("This comment can no longer be changed.", 409);
  return row;
}

const activityOf = async (brandId: string, replyId: string): Promise<CommentReplyActivity> => {
  const rows = await db.select().from(replies).where(eq(replies.id, replyId)).limit(1);
  return (await toActivity(brandId, rows))[0]!;
};

/** Moves the row only if nothing else moved it first. */
async function take(row: ReplyRow, set: Partial<typeof replies.$inferInsert>): Promise<void> {
  const taken = await db
    .update(replies)
    .set({ ...set, updatedAt: new Date() })
    .where(and(eq(replies.id, row.id), eq(replies.brandId, row.brandId), eq(replies.status, row.status)))
    .returning({ id: replies.id });
  if (!taken.length) throw new ReplyActionError("This comment was just changed. Refresh and try again.", 409);
}

/** `onlyDrafted`: bulk send, which never posts a held or failed comment even if it became one a moment ago. */
export async function sendReplyNow(args: { brandId: string; replyId: string; text?: string; userId: string; onlyDrafted?: boolean }): Promise<CommentReplyActivity> {
  const row = await actionable(args.brandId, args.replyId);
  if (args.onlyDrafted && row.status !== "drafted") throw new ReplyActionError("This comment can no longer be changed.", 409);
  const text = (args.text ?? row.replyText ?? "").trim();
  if (!text) throw new ReplyActionError("Write a reply first.", 400);
  if (text.length > MAX_REPLY) throw new ReplyActionError(`Keep the reply to ${MAX_REPLY} characters or fewer.`, 400);
  const brand = await brandRow(args.brandId);
  const account = await instagramAccount(args.brandId);
  const blocker = instagramBlocker(account, brand!.workspaceId);
  if (!account || blocker) throw new ReplyActionError(blocker!, 409);

  await take(row, { status: "sending", replyText: text, sentBy: args.userId, attempts: 0, sendAfter: null });
  const delivery = await deliverReply(row, text, account);
  if (delivery.kind === "sent") await updateReply(row.id, { status: "sent", replyCommentId: delivery.replyCommentId, sentAt: new Date(), reason: null });
  else if (delivery.kind === "answered") await updateReply(row.id, { status: "skipped", reason: ALREADY_ANSWERED, sentBy: null });
  else if (delivery.kind === "gone") await updateReply(row.id, { status: "skipped", reason: DELETED, sentBy: null });
  else await updateReply(row.id, { status: "failed", reason: delivery.message });
  return activityOf(args.brandId, row.id);
}

export async function dismissReply(args: { brandId: string; replyId: string }): Promise<CommentReplyActivity> {
  const row = await actionable(args.brandId, args.replyId);
  await take(row, { status: "skipped", reason: DISMISSED, sendAfter: null, decidedAt: new Date() });
  return activityOf(args.brandId, row.id);
}
