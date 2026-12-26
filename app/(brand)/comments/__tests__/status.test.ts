import { describe, expect, it } from "vitest";
import { REPLY_STATUSES, type CommentReplyActivity, type ReplyStatus } from "@/lib/comment-replies/types";
import { groupActivity, STATUS_LABELS } from "../status";

const row = (id: string, status: ReplyStatus, day: number): CommentReplyActivity => ({
  id,
  username: "sam",
  comment: "Nice",
  reply: null,
  status,
  reason: null,
  postUrl: null,
  at: `2026-12-0${day}T12:00:00.000Z`,
});

describe("STATUS_LABELS", () => {
  it("has plain words for every status", () => {
    for (const status of REPLY_STATUSES) expect(STATUS_LABELS[status]).toBeTruthy();
    expect(STATUS_LABELS.held).toBe("Needs a person");
  });
});

describe("groupActivity", () => {
  it("puts drafted and held comments first, each group newest first", () => {
    const { waiting, earlier } = groupActivity([row("a", "sent", 4), row("b", "drafted", 1), row("c", "failed", 5), row("d", "held", 3)]);
    expect(waiting.map((r) => r.id)).toEqual(["d", "b"]);
    expect(earlier.map((r) => r.id)).toEqual(["c", "a"]);
  });
});
