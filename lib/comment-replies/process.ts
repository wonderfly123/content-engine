/**
 * The comment replies worker, run every minute: recovers claims left by a run that died, queues new comments, posts the
 * replies that are due, then reads waiting comments. A row is claimed (status sending or deciding) in one statement
 * before anything is done with it, so two runs never work on the same one. Returns counts only, and logs nothing about
 * a comment or a person.
 */
import { and, asc, eq, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { instagramCommentReplies as replies, type StoredReplyStatus } from "@/lib/db/schema";
import { instagramAccount } from "./account";
import { InstagramReplyError } from "./graph";
import { DAY_MS, queueNewComments } from "./ingest";
import { fromBeforeSwitchOn, MAX_ATTEMPTS, readComment, TOO_OLD, TURNED_OFF } from "./read-comment";
import { ALREADY_ANSWERED, deliverReply, DELETED, readLiveComment, updateReply, type ReplyRow } from "./send";
import { brandRow, instagramBlocker, settingsOf } from "./settings";

const STUCK_MS = 5 * 60_000;
const RETRY_MS = 5 * 60_000;
const DEFAULT_LIMIT = 10;

export interface ProcessCounts {
  disabled?: true;
  queued: number;
  recovered: number;
  drafted: number;
  scheduled: number;
  sent: number;
  held: number;
  skipped: number;
  waiting: number;
  retry: number;
  failed: number;
}

export interface ProcessOptions {
  /** The most comments to read, and the most replies to post, in one run. */
  limit?: number;
  now?: Date;
  /** No new work is claimed after this long. */
  deadlineMs?: number;
}

/** Moves the first row that matches from one status to another, or null. Atomic: a row another run holds is passed over. */
async function claim(from: StoredReplyStatus, to: StoredReplyStatus, match: SQL | undefined, now: Date): Promise<ReplyRow | null> {
  const next = db
    .select({ id: replies.id })
    .from(replies)
    .where(and(eq(replies.status, from), match))
    .orderBy(asc(replies.commentAt))
    .limit(1)
    .for("update", { skipLocked: true });
  const [row] = await db
    .update(replies)
    .set({ status: to, updatedAt: now })
    // `=` and not `in`: a scalar subquery runs once, where Postgres may re-run a limited `in` subquery and take more rows.
    .where(and(eq(replies.status, from), sql`${replies.id} = (${next})`))
    .returning();
  return row ?? null;
}

/** A send that died part way may or may not have arrived: look at the thread before doing anything else. */
async function recoverSending(row: ReplyRow, now: Date, counts: ProcessCounts): Promise<void> {
  const account = await instagramAccount(row.brandId);
  // Not connected: nothing can be checked, so the row stays claimed and is looked at again later.
  if (!account) return;
  try {
    const live = await readLiveComment(row, account);
    if (live.ownReply) {
      await updateReply(row.id, { status: "sent", replyCommentId: live.ownReply.id, sentAt: now, sendAfter: null, reason: null }, now);
      counts.sent++;
      return;
    }
  } catch (err) {
    if (!(err instanceof InstagramReplyError)) throw err;
    if (err.kind === "gone") {
      await updateReply(row.id, { status: "skipped", reason: DELETED, sendAfter: null }, now);
      counts.skipped++;
      return;
    }
    // The thread could not be read, so nothing is known about the send. Stays claimed and is looked at again later,
    // but not for ever: after a few tries a person is told.
    const tries = row.attempts + 1;
    if (tries >= MAX_ATTEMPTS) {
      await updateReply(row.id, { status: "failed", attempts: tries, reason: err.message, sendAfter: null }, now);
      counts.failed++;
    } else {
      await updateReply(row.id, { attempts: tries }, now);
    }
    return;
  }
  const attempts = row.attempts + 1;
  if (attempts >= MAX_ATTEMPTS) {
    await updateReply(row.id, { status: "failed", attempts, reason: "The reply could not be posted.", sendAfter: null }, now);
    counts.failed++;
    return;
  }
  await updateReply(row.id, { status: "queued", attempts, sendAfter: now }, now);
  counts.recovered++;
}

async function recoverStuck(now: Date, counts: ProcessCounts): Promise<void> {
  const stale = lt(replies.updatedAt, new Date(now.getTime() - STUCK_MS));
  const reading = await db
    .select()
    .from(replies)
    .where(and(eq(replies.status, "deciding"), stale))
    .limit(50);
  for (const row of reading) {
    const attempts = row.attempts + 1;
    const gaveUp = attempts >= MAX_ATTEMPTS;
    await db
      .update(replies)
      .set({ status: gaveUp ? "failed" : "pending", attempts, reason: gaveUp ? "Something went wrong reading this comment." : null, updatedAt: now })
      .where(and(eq(replies.id, row.id), eq(replies.status, "deciding"), stale));
    counts[gaveUp ? "failed" : "recovered"]++;
  }
  for (let i = 0; i < DEFAULT_LIMIT; i++) {
    // Claimed by its own status: moving `updatedAt` forward keeps other runs off it.
    const row = await claim("sending", "sending", stale, now);
    if (!row) break;
    await recoverSending(row, now, counts);
  }
}

async function sendOne(row: ReplyRow, now: Date, counts: ProcessCounts): Promise<void> {
  const end = async (status: "skipped" | "failed" | "drafted", reason: string | null) => {
    await updateReply(row.id, { status, reason, sendAfter: null }, now);
    counts[status]++;
  };
  const brand = await brandRow(row.brandId);
  if (!brand || brand.status !== "active" || !settingsOf(brand).enabled || fromBeforeSwitchOn(brand, row.commentAt)) return end("skipped", TURNED_OFF);
  if (settingsOf(brand).mode !== "auto") return end("drafted", row.reason);
  if (now.getTime() - row.commentAt.getTime() > DAY_MS) return end("skipped", TOO_OLD);
  const account = await instagramAccount(brand.id);
  const blocker = instagramBlocker(account, brand.workspaceId);
  if (!account || blocker) return end("failed", blocker);
  if (!row.replyText) return end("failed", "There was no reply to post.");

  const delivery = await deliverReply(row, row.replyText, account);
  if (delivery.kind === "sent") {
    await updateReply(row.id, { status: "sent", replyCommentId: delivery.replyCommentId, sentAt: now, sendAfter: null, reason: null }, now);
    counts.sent++;
    return;
  }
  if (delivery.kind === "answered") return end("skipped", ALREADY_ANSWERED);
  if (delivery.kind === "gone") return end("skipped", DELETED);
  if (delivery.kind === "auth") return end("failed", delivery.message);
  const attempts = row.attempts + 1;
  if (attempts >= MAX_ATTEMPTS) {
    await updateReply(row.id, { status: "failed", attempts, reason: delivery.message, sendAfter: null }, now);
    counts.failed++;
    return;
  }
  await updateReply(row.id, { status: "queued", attempts, sendAfter: new Date(now.getTime() + RETRY_MS) }, now);
  counts.retry++;
}

export async function processCommentReplies(options: ProcessOptions = {}): Promise<ProcessCounts> {
  const counts: ProcessCounts = { queued: 0, recovered: 0, drafted: 0, scheduled: 0, sent: 0, held: 0, skipped: 0, waiting: 0, retry: 0, failed: 0 };
  if (process.env.COMMENT_REPLIES_DISABLED === "1") return { ...counts, disabled: true };
  const now = options.now ?? new Date();
  const limit = options.limit ?? DEFAULT_LIMIT;
  const stopAt = Date.now() + (options.deadlineMs ?? Infinity);
  const inTime = () => Date.now() < stopAt;
  const due = or(isNull(replies.sendAfter), lte(replies.sendAfter, now));

  await recoverStuck(now, counts);
  counts.queued = await queueNewComments(now);
  // Due replies first: reading comments takes longer and must not starve them.
  for (let i = 0; i < limit && inTime(); i++) {
    const row = await claim("queued", "sending", due, now);
    if (!row) break;
    try {
      await sendOne(row, now, counts);
    } catch {
      // Left as sending: the thread is checked before it is ever tried again.
      console.error("comment replies: a send stopped part way");
    }
  }
  for (let i = 0; i < limit && inTime(); i++) {
    const row = await claim("pending", "deciding", due, now);
    if (!row) break;
    try {
      counts[await readComment(row, now)]++;
    } catch {
      // Left as deciding: recovered after a few minutes.
      console.error("comment replies: reading a comment stopped part way");
    }
  }
  return counts;
}
