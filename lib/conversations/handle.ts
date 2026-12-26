/**
 * One message from the app, through the routing rules into its thread:
 *
 *  - "new reel" / "new story" (or the app's buttons) opens a new thread.
 *  - Anything else goes to the thread the person is looking at.
 *  - Answers to "Reel or story?" / "Which brand?" are remembered on the thread.
 *  - "yes" asks the editor seam to approve this thread's pending preview.
 *  - Everything else is handed to the editor (lib/conversations/editor.ts).
 *
 * The reply is stored in the thread; the caller returns it in the API response.
 */
import { CHATS_DISABLED, chatsOffBrandIds } from "@/lib/auth/chats";
import { atLeast, CANNOT_APPROVE } from "@/lib/auth/roles";
import { AccessError, listMemberships, membershipReachesRecord, VIEWER_READ_ONLY } from "@/lib/auth/workspace";
import { CHATS_OFF_MESSAGE } from "@/lib/brands/chats";
import { db } from "@/lib/db";
import type { ConversationKind } from "@/lib/db/enums";
import { EXTERNAL_NOTE_REPLY, isNoteForExternalCut } from "@/lib/editor/external-notes";
import { ASK_WHEN, currentCut, scheduleCurrentCut, UNDO_WORDS, unscheduleCurrentCut } from "@/lib/editor/approval";
import type { ConversationAccess } from "./access";
import { approvePendingPreview, handOffToEditor, type EditorHandoff } from "./editor";
import { parsePostTime } from "./post-time";
import { decide, NOTHING_TO_APPROVE, normalize, replyFor, type Decision } from "./router";
import { activeBrands, addMessage, createThread, getThread, hasAskedBrand, updateThread, type ConversationRow } from "./store";

export const MAX_BODY_CHARS = 1600;

export interface InboundInput {
  workspaceId: string;
  userId: string;
  body: string;
  /** The thread the person is looking at (already checked with requireConversation). */
  threadId?: string;
  /** The New reel / New story buttons name the brand directly. */
  brandId?: string;
  /** The address the request came in on, for the editor's callbacks when APP_URL is not set. */
  origin?: string | null;
}

export interface InboundResult {
  conversationId: string | null;
  reply: string | null;
}

export class ThreadClosedError extends Error {
  constructor() {
    super("This thread is closed. Start a new reel or story.");
    this.name = "ThreadClosedError";
  }
}

/**
 * A time ("tonight", "tomorrow 9am", "now") for a thread whose cut is approved, or UNDO for one
 * that's scheduled. Stores the exchange in the thread and returns the reply; null when the message
 * is something else.
 */
async function afterApproval(input: InboundInput, thread: ConversationRow, body: string): Promise<InboundResult | null> {
  const undo = UNDO_WORDS.has(normalize(body));
  const time = undo ? null : parsePostTime(body);
  if (!undo && !time) return null;
  const current = await currentCut(thread.id);
  if (!current) return null;
  if (time && current.stage !== "approved") return null;
  if (undo && current.stage !== "scheduled") return null;

  const memberships = await listMemberships(input.userId);
  const membership = memberships.find((m) => m.workspaceId === thread.workspaceId);
  if (!membership) return null;
  const access: ConversationAccess = {
    user: { userId: input.userId, email: "", role: "user", status: "active", flags: [] },
    workspaceId: thread.workspaceId,
    role: membership.role,
    conversation: thread,
  };
  await addMessage({ conversationId: thread.id, direction: "in", body, authorUserId: input.userId });
  let reply: string;
  if (!atLeast(membership.role, "brand_admin")) {
    // Scheduling and unscheduling are a brand admin's.
    reply = CANNOT_APPROVE;
  } else if (undo) {
    reply = (await unscheduleCurrentCut(access)) ? `Unscheduled. ${ASK_WHEN}` : "It's already posting, so it can't be stopped now.";
  } else {
    try {
      const done = await scheduleCurrentCut(access, time!.when, time!.now);
      reply = done ? `${done.line}${time!.now ? "" : " Reply UNDO to unschedule."}` : NOTHING_TO_APPROVE;
    } catch (err) {
      reply = `Couldn't schedule it: ${(err as Error).message}`;
    }
  }
  await addMessage({ conversationId: thread.id, direction: "out", body: reply });
  return { conversationId: thread.id, reply };
}

export async function handleInbound(input: InboundInput): Promise<InboundResult> {
  const body = input.body.trim().slice(0, MAX_BODY_CHARS);

  // Only brands the sender's membership reaches (a staff member's brand list) are ever offered or reached.
  const membership = (await listMemberships(input.userId)).find((m) => m.workspaceId === input.workspaceId);
  if (!membership) throw new AccessError(404, "Not found.");
  // A viewer looks and downloads; a message to the editor would make or change content.
  if (membership.role === "viewer") return { conversationId: null, reply: VIEWER_READ_ONLY };
  const candidates = (await activeBrands(input.workspaceId)).filter((b) => !membership.brandIds || membership.brandIds.includes(b.id));
  // Brands with Chats off are never offered, never reached and never written to (their threads are kept as they are).
  const off = await chatsOffBrandIds(candidates.map((b) => b.id));
  const brands = candidates.filter((b) => !off.has(b.id));
  if (candidates.length > 0 && brands.length === 0) return { conversationId: null, reply: CHATS_OFF_MESSAGE };
  const single = brands.length === 1 ? brands[0].id : null;
  let target: ConversationRow | null = null;
  if (input.threadId) {
    target = await getThread(input.threadId, input.workspaceId);
    if (target && !membershipReachesRecord(membership, { brandId: target.brandId, madeBy: target.startedBy }, input.userId)) throw new AccessError(404, "Not found.");
    if (target?.brandId && (await chatsOffBrandIds([target.brandId])).has(target.brandId)) throw new AccessError(403, CHATS_DISABLED);
  }
  // The messages route hands campaign chats to lib/campaigns/chat.ts; they never take this path.
  if (target?.kind === "campaign") throw new AccessError(404, "Not found.");
  // After approval: a time schedules it, UNDO takes it off the calendar.
  if (target && target.status === "open") {
    const after = await afterApproval(input, target, body);
    if (after) return after;
  }

  const state = target ? { kind: target.kind, brandId: target.brandId } : { kind: null, brandId: single };
  const decided = decide({ body, thread: state, brands });
  const decision: Decision =
    decided.type === "new_thread" && input.brandId && brands.some((b) => b.id === input.brandId) ? { ...decided, brandId: input.brandId } : decided;

  // A thread id from another workspace is never a way in (the routes have already said 404).
  if (input.threadId && !target) throw new AccessError(404, "Not found.");
  if (target && target.status !== "open" && decision.type !== "new_thread") throw new ThreadClosedError();
  if (decision.type === "approve" && !target) return { conversationId: null, reply: NOTHING_TO_APPROVE };

  const { thread, inboundId } = await db.transaction(async (tx) => {
    let t: ConversationRow;
    if (decision.type === "new_thread") {
      // Several can run at once: starting one never closes another.
      t = await createThread({ workspaceId: input.workspaceId, userId: input.userId, kind: decision.kind, brandId: decision.brandId }, tx);
    } else if (!target) {
      t = await createThread({ workspaceId: input.workspaceId, userId: input.userId, kind: null, brandId: single }, tx);
    } else {
      t = target;
    }
    const patch: { kind?: ConversationKind; brandId?: string } = {};
    if (decision.type === "answer" && decision.kind && !t.kind) patch.kind = decision.kind;
    if ((decision.type === "answer" || decision.type === "message") && decision.brandId && !t.brandId) patch.brandId = decision.brandId;
    if (Object.keys(patch).length > 0) t = await updateThread(t.id, patch, tx);
    const inbound = await addMessage({ conversationId: t.id, direction: "in", body, authorUserId: input.userId }, tx);
    return { thread: t, inboundId: inbound.id };
  });

  let editor: EditorHandoff | undefined;
  let reply: string | null;
  // Approve and schedule were decided above, so only a plain note reaches here. On a cut uploaded from
  // someone's computer (and no clips of the thread's own) it is saved for them, not sent to the cloud editor.
  const noteForExternal = decision.type === "message" && (await isNoteForExternalCut(thread.id));
  if (decision.type === "message" && !noteForExternal) editor = await handOffToEditor(thread.id, inboundId, input.origin);
  if (noteForExternal) {
    reply = EXTERNAL_NOTE_REPLY;
  } else if (decision.type === "approve") {
    // "Yes" approves the cut: a brand admin's. Anyone else is told so and nothing changes.
    const approval = atLeast(membership.role, "brand_admin") ? await approvePendingPreview(thread.id) : null;
    reply = !approval ? CANNOT_APPROVE : approval.approved ? "Approved. Pick when it posts below the cut." : NOTHING_TO_APPROVE;
  } else {
    reply = replyFor(decision, { thread: { kind: thread.kind, brandId: thread.brandId }, brands, askedBrand: await hasAskedBrand(thread.id) }, editor);
  }
  if (reply) await addMessage({ conversationId: thread.id, direction: "out", body: reply });
  return { conversationId: thread.id, reply };
}
