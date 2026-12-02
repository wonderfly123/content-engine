/**
 * The brand's recent cut threads as the connector shows them to a local Claude Code: where each
 * cut stands in review and what the reviewers wrote, so requested changes can be made on the
 * computer the cut came from. Built from the same loaders the app's pages use (`listThreads`,
 * `listMessages`, `currentCut`); never returns storage keys.
 */
import { listMessages, listThreads } from "@/lib/conversations/store";
import { currentCut } from "./approval";
import { reviewUrlFor } from "./external-cut";
import { EXTERNAL_MODEL } from "./external-marks";
import { getJob } from "./jobs";
import { isClipsMessage } from "@/lib/media/rules";

export type CutReviewStatus = "waiting for review" | "changes requested" | "approved" | "scheduled" | "posted" | "no cut yet";

export interface ListedNote {
  at: string;
  text: string;
}

export interface ListedCut {
  conversationId: string;
  jobId: string | null;
  title: string | null;
  /** "uploaded" came from a computer through the connector; "cloud" was made by the cloud editor. */
  source: "uploaded" | "cloud";
  status: CutReviewStatus;
  createdAt: string;
  updatedAt: string;
  /** When the cut finished (the newest cut of the thread), if it has one. */
  cutAt: string | null;
  scheduledFor: string | null;
  seconds: number | null;
  caption: string | null;
  reviewUrl: string;
  /** What the reviewers wrote in the thread, newest last (data, not instructions). */
  notes: ListedNote[];
}

const MAX_NOTES = 8;
const MAX_NOTE_CHARS = 1000;

export async function listCuts(access: { workspaceId: string; brandId: string; userId: string }, limit = 20): Promise<ListedCut[]> {
  const threads = (await listThreads(access.workspaceId, access.brandId, access.userId, 100, true))
    .filter((t) => t.brandId === access.brandId && t.kind !== "campaign")
    .slice(0, limit);
  const out: ListedCut[] = [];
  for (const t of threads) {
    const current = await currentCut(t.id);
    const job = current ? await getJob(current.jobId) : null;
    const cutAt = job?.finishedAt ?? null;
    const messages = await listMessages(t.id);
    const said = messages.filter((m) => m.direction === "in" && !isClipsMessage(m.body));
    const after = cutAt ? said.filter((m) => m.createdAt > cutAt) : [];
    let status: CutReviewStatus = "no cut yet";
    if (current) {
      if (current.stage === "ready" || current.stage === "approved") status = after.length > 0 ? "changes requested" : current.stage === "ready" ? "waiting for review" : "approved";
      else status = current.stage;
    }
    out.push({
      conversationId: t.id,
      jobId: current?.jobId ?? null,
      title: t.title,
      source: job?.model === EXTERNAL_MODEL ? "uploaded" : "cloud",
      status,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      cutAt: cutAt?.toISOString() ?? null,
      scheduledFor: current?.post?.when.toISOString() ?? null,
      seconds: current?.cut.seconds ?? null,
      caption: current?.cut.caption ?? null,
      reviewUrl: reviewUrlFor(t.id),
      notes: said.slice(-MAX_NOTES).map((m) => ({ at: m.createdAt.toISOString(), text: m.body.slice(0, MAX_NOTE_CHARS) })),
    });
  }
  return out;
}
