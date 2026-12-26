import { describe, expect, it, vi } from "vitest";
import type { CommentRepliesResponse, CommentReplyActivity, CommentReplyBulkAction, CommentReplyBulkResponse } from "@/lib/comment-replies/types";
import { firstPageOnly, mergePages, withRow, withSaved, withSettings, type CommentPages } from "../cache";
import { bulkSummary, sendInBatches } from "../send-batches";

const row = (id: string, comment = "Nice"): CommentReplyActivity => ({ id, username: "sam", comment, reply: "Thanks", status: "drafted", reason: null, postUrl: null, at: "2026-01-01T00:00:00.000Z" });
const first: CommentRepliesResponse = {
  settings: { enabled: true, mode: "review", guidance: "" },
  canEdit: true,
  blocker: null,
  activity: [row("a"), row("b")],
  nextCursor: "one",
  waiting: 3,
  ready: 3,
  asOf: "2026-01-01T00:00:00.000Z",
};
const data: CommentPages = { pages: [first, { activity: [row("b"), row("c")], nextCursor: null }], pageParams: [null, "one"] };

describe("cached pages", () => {
  it("reads as one list with no repeats", () => {
    const merged = mergePages(data);
    expect(merged.activity.map((a) => a.id)).toEqual(["a", "b", "c"]);
    expect(merged).toMatchObject({ waiting: 3, nextCursor: null });
  });

  it("keeps the loaded pages through changes", () => {
    expect(mergePages(withRow(data, row("c", "Edited"))).activity[2]!.comment).toBe("Edited");
    expect(mergePages(withSettings(data, { mode: "auto" })).settings.mode).toBe("auto");
    const saved = withSaved(data, { ...first, activity: [], nextCursor: null, waiting: 9 });
    expect(mergePages(saved)).toMatchObject({ waiting: 9, activity: [{ id: "a" }, { id: "b" }, { id: "c" }] });
    expect(firstPageOnly(data).pages).toHaveLength(1);
  });
});

const answer = (action: CommentReplyBulkAction, remaining: number, tried: string[]): CommentReplyBulkResponse => ({
  results: tried.map((id) => ({ id, status: "sent" })),
  sent: tried.length,
  failed: 0,
  skipped: 0,
  remaining,
});

describe("sendInBatches", () => {
  const ids = Array.from({ length: 12 }, (_, i) => `id${i}`);

  it("sends the selected ids a few at a time, asking again for the ones not reached", async () => {
    const calls: string[][] = [];
    const send = vi.fn(async (action: CommentReplyBulkAction) => {
      const batch = "ids" in action ? action.ids : [];
      calls.push(batch);
      const tried = calls.length === 1 ? batch.slice(0, 2) : batch;
      return answer(action, batch.length - tried.length, tried);
    });
    const done: number[] = [];
    expect(await sendInBatches({ ids }, send, (p) => done.push(p.done))).toEqual({ sent: 12, failed: 0, skipped: 0 });
    expect(calls.map((c) => c.length)).toEqual([5, 5, 5]);
    expect(calls[1]![0]).toBe("id2");
    expect(done).toEqual([0, 2, 7]);
  });

  it("calls for all until nothing remains, and stops if a call gets nowhere", async () => {
    let left = 150;
    const send = async (action: CommentReplyBulkAction) => {
      const tried = ids.slice(0, Math.min(left, 100));
      const sent = left > 100 ? Array.from({ length: 100 }, (_, i) => `x${i}`) : tried;
      left -= Math.min(left, 100);
      return answer(action, left, left ? sent : Array.from({ length: 50 }, (_, i) => `y${i}`));
    };
    expect(await sendInBatches({ all: true, until: first.asOf, total: 150 }, send, () => undefined)).toMatchObject({ sent: 150 });
    const stuck = vi.fn(async (action: CommentReplyBulkAction) => answer(action, 4, []));
    await sendInBatches({ all: true, until: first.asOf, total: 4 }, stuck, () => undefined);
    await sendInBatches({ ids }, stuck, () => undefined);
    expect(stuck).toHaveBeenCalledTimes(2);
  });

  it("says how it ended", () => {
    expect(bulkSummary({ sent: 11, failed: 1, skipped: 0 })).toBe("11 sent, 1 could not be sent");
  });
});
