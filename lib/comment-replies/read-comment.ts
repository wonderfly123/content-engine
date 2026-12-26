/** The worker's work on one claimed comment: check it may still be answered, ask Claude, and store the outcome. */
import { and, count, desc, eq, gt, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { completerForBrand } from "@/lib/credentials/clients";
import { MissingCredentialError } from "@/lib/credentials/store";
import { db } from "@/lib/db";
import { instagramCommentReplies as replies } from "@/lib/db/schema";
import { LLMError, NUANCED_MODEL } from "@/lib/llm";
import { instagramAccount } from "./account";
import { recentCorrections, rejectedDrafts } from "./corrections";
import { buildReplyPrompt, checkReply, parseDecision } from "./decide";
import { InstagramReplyError } from "./graph";
import { DAY_MS } from "./ingest";
import { ALREADY_ANSWERED, DELETED, readLiveComment, updateReply, type ReplyRow } from "./send";
import { brandRow, replyBlocker, settingsOf, type BrandRow } from "./settings";

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
export const HOURLY_CAP = 30;
const PER_PERSON_CAP = 2;
export const MAX_ATTEMPTS = 3;
const MAX_TOKENS = 400;
const SEND_DELAY = { min: 45, max: 180 };

export const TURNED_OFF = "Comment replies were turned off.";
export const TOO_OLD = "Too old to answer.";

export type ReadOutcome = "drafted" | "scheduled" | "held" | "skipped" | "waiting" | "retry" | "failed";

/** The newest replies posted or about to be, newest first. */
export async function recentReplies(brandId: string): Promise<string[]> {
  const rows = await db
    .select({ text: replies.replyText })
    .from(replies)
    .where(and(eq(replies.brandId, brandId), inArray(replies.status, ["sent", "queued", "sending"]), isNotNull(replies.replyText)))
    .orderBy(desc(sql`coalesce(${replies.sentAt}, ${replies.updatedAt})`))
    .limit(5);
  return rows.map((r) => r.text!);
}

async function overHourlyCap(brandId: string, now: Date): Promise<boolean> {
  const [row] = await db
    .select({ n: count() })
    .from(replies)
    .where(
      and(
        eq(replies.brandId, brandId),
        or(inArray(replies.status, ["queued", "sending"]), and(eq(replies.status, "sent"), gt(replies.sentAt, new Date(now.getTime() - HOUR_MS)))),
      ),
    );
  return Number(row?.n ?? 0) >= HOURLY_CAP;
}

async function answeredPersonEnough(row: ReplyRow, now: Date): Promise<boolean> {
  const person = row.fromId ? eq(replies.fromId, row.fromId) : row.fromUsername ? eq(replies.fromUsername, row.fromUsername) : null;
  if (!person || !row.mediaId) return false;
  const [found] = await db
    .select({ n: count() })
    .from(replies)
    .where(
      and(
        eq(replies.brandId, row.brandId),
        eq(replies.mediaId, row.mediaId),
        person,
        ne(replies.id, row.id),
        inArray(replies.status, ["sent", "queued", "sending", "drafted"]),
        gt(replies.updatedAt, new Date(now.getTime() - DAY_MS)),
      ),
    );
  return Number(found?.n ?? 0) >= PER_PERSON_CAP;
}

/** Whether a comment arrived while the brand's replies were off. */
export const fromBeforeSwitchOn = (brand: BrandRow, commentAt: Date): boolean => {
  const at = Date.parse(settingsOf(brand).enabledAt ?? "");
  return !Number.isNaN(at) && commentAt.getTime() < at;
};

/** A plain reason for a failure, with nothing secret in it. */
function reasonFor(err: unknown): string {
  if (err instanceof InstagramReplyError) return err.message;
  if (err instanceof LLMError) return "Claude could not write a reply. Check the key in Settings > AI keys.";
  return "Something went wrong reading this comment.";
}

export async function readComment(row: ReplyRow, now: Date): Promise<ReadOutcome> {
  const skip = async (reason: string): Promise<ReadOutcome> => {
    await updateReply(row.id, { status: "skipped", reason, sendAfter: null, decidedAt: now }, now);
    return "skipped";
  };
  /** Back in line, not to be read again for a while so it does not crowd out the others. */
  const wait = async (minutes: number): Promise<ReadOutcome> => {
    await updateReply(row.id, { status: "pending", sendAfter: new Date(now.getTime() + minutes * MINUTE_MS) }, now);
    return "waiting";
  };
  try {
    const brand = await brandRow(row.brandId);
    if (!brand || brand.status !== "active" || !settingsOf(brand).enabled || fromBeforeSwitchOn(brand, row.commentAt)) return await skip(TURNED_OFF);
    const old = now.getTime() - row.commentAt.getTime() > DAY_MS;
    const blocker = await replyBlocker(brand);
    if (blocker) return await (old ? skip(blocker) : wait(10));
    if (old) return await skip(TOO_OLD);
    if (await overHourlyCap(brand.id, now)) return await wait(5);
    if (await answeredPersonEnough(row, now)) return await skip("Already answered this person on this post.");
    const account = await instagramAccount(brand.id);
    if (!account) return await wait(10);

    const live = await readLiveComment(row, account);
    if (live.ownComment) return await skip("This is the brand's own comment.");
    if (live.ownReply) return await skip(ALREADY_ANSWERED);
    const commentText = live.thread.text;
    const commenter = live.thread.username || row.fromUsername || "";
    const recent = await recentReplies(brand.id);
    const settings = settingsOf(brand);

    const claude = await completerForBrand(brand.id);
    const [corrections, rejected] = await Promise.all([recentCorrections(brand.id), rejectedDrafts(brand.id)]);
    const prompt = buildReplyPrompt({ brand, guidance: settings.guidance, caption: live.caption, commentUsername: commenter, commentText, recentReplies: recent, corrections, rejected });
    const answer = await claude.complete({ model: NUANCED_MODEL, ...prompt, maxTokens: MAX_TOKENS });
    const decision = parseDecision(answer.text);

    const usage = { model: NUANCED_MODEL, inputTokens: answer.inputTokens, outputTokens: answer.outputTokens };
    // What Claude wrote, kept as it was so a person's later changes can be learned from.
    const draftText = decision.action === "reply" && decision.reply.trim() ? decision.reply : null;
    const decided = { ...usage, commentText, fromUsername: commenter || null, draftText, decidedAt: now, sendAfter: null };
    const finish = async (status: "drafted" | "held" | "skipped", reason: string, replyText: string | null): Promise<ReadOutcome> => {
      await updateReply(row.id, { ...decided, status, reason: reason || null, replyText }, now);
      return status;
    };
    if (decision.action === "skip") return await finish("skipped", decision.reason, null);
    if (decision.action === "hold") return await finish("held", decision.reason, null);
    const checked = checkReply(decision.reply, { commenter: commenter || null, bannedWords: brand.voiceJson.bannedWords ?? [], recentReplies: recent });
    if (!checked.ok) return await finish("held", checked.reason, null);

    // Read the mode again: the admin may have changed it while Claude was writing.
    const latest = await brandRow(brand.id);
    if (!latest || settingsOf(latest).mode !== "auto") return await finish("drafted", decision.reason, checked.text);
    const seconds = SEND_DELAY.min + Math.floor(Math.random() * (SEND_DELAY.max - SEND_DELAY.min + 1));
    await updateReply(row.id, { ...decided, status: "queued", reason: decision.reason || null, replyText: checked.text, sendAfter: new Date(now.getTime() + seconds * 1000), attempts: 0 }, now);
    return "scheduled";
  } catch (err) {
    if (err instanceof MissingCredentialError) return wait(10);
    if (err instanceof InstagramReplyError && err.kind === "gone") return skip(DELETED);
    const attempts = row.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await updateReply(row.id, { status: "failed", attempts, reason: reasonFor(err), sendAfter: null, decidedAt: now }, now);
      return "failed";
    }
    await updateReply(row.id, { status: "pending", attempts, sendAfter: new Date(now.getTime() + MINUTE_MS) }, now);
    return "retry";
  }
}
