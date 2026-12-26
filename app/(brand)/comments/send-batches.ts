import { BULK_MAX, type CommentReplyBulkAction, type CommentReplyBulkResponse } from "@/lib/comment-replies/types";

/** Few per request, so the progress line moves while selected replies go out. */
const SELECTED_STEP = 5;

export type BulkTarget = { ids: string[] } | { all: true; until: string; total: number };

export interface BulkTally {
  sent: number;
  failed: number;
  skipped: number;
}

export interface BulkProgress {
  done: number;
  total: number;
}

/** Calls the bulk endpoint until everything confirmed has been tried. Stops if a call gets nowhere. */
export async function sendInBatches(
  target: BulkTarget,
  send: (action: CommentReplyBulkAction) => Promise<CommentReplyBulkResponse>,
  onProgress: (progress: BulkProgress, tally: BulkTally) => void,
): Promise<BulkTally> {
  const tally: BulkTally = { sent: 0, failed: 0, skipped: 0 };
  const total = "ids" in target ? target.ids.length : target.total;
  let pending = "ids" in target ? target.ids : [];
  let done = 0;
  for (;;) {
    const batch = pending.slice(0, Math.min(SELECTED_STEP, BULK_MAX));
    onProgress({ done, total }, { ...tally });
    const res = await send("ids" in target ? { action: "send", ids: batch } : { action: "send", all: true, until: target.until });
    tally.sent += res.sent;
    tally.failed += res.failed;
    tally.skipped += res.skipped;
    done += res.results.length;
    if ("ids" in target) {
      // Nothing remaining: the whole batch is dealt with, including any id the server ignored.
      const tried = new Set(res.remaining ? res.results.map((r) => r.id) : batch);
      pending = pending.filter((id) => !tried.has(id));
      if (!pending.length || !tried.size) break;
    } else if (!res.remaining || !res.results.length) break;
  }
  return tally;
}

/** "11 sent, 1 could not be sent". */
export function bulkSummary({ sent, failed, skipped }: BulkTally): string {
  const parts = [`${sent} sent`];
  if (failed) parts.push(`${failed} could not be sent`);
  if (skipped) parts.push(`${skipped} skipped`);
  return parts.join(", ");
}
