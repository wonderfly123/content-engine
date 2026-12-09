/**
 * An Accept queued on a clip edit render (lib/reels/accept-queue.ts): when it counts, what landing and failing the
 * render do to it (lib/reels/cloud-clips.ts), and which review page lists a cut being finished (lib/reels/review-lists.ts).
 */
import { describe, expect, it } from "vitest";
import { ACCEPT_NOT_FINISHED, QUEUE_START_MS, finishing, landedQueue, pendingQueue, queueStalled } from "@/lib/reels/accept-queue";
import { acceptFinishing, failRender, landRender, queuedAccept, renderState } from "@/lib/reels/cloud-clips";
import { canOpen, claudeQueueCount, listedOn, stageOrder } from "@/lib/reels/review-lists";
import type { CloudRender, QueuedAccept, ReelCutView, UploadedCut } from "@/lib/reels/stores/types";

const A = "11111111-1111-4111-8111-111111111111";
const now = new Date("2026-12-09T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const render = (over: Partial<CloudRender> = {}): CloudRender => ({ jobId: "j1", requestedAt: ago(60_000), by: "u", list: [{ assetId: A, in: 1, dur: 3, speed: 1 }], key: "ws/x/reels/r/v2.mp4", ...over });
const queue = (over: Partial<QueuedAccept> = {}): QueuedAccept => ({ afterJob: "j1", at: ago(30_000), by: "u", slug: "alpha", origin: null, text: { value: "New words", seconds: 3, x: 50, y: 30 }, voice: null, ...over });
const cut = (clips: Partial<NonNullable<UploadedCut["clips"]>> = {}, over: Partial<UploadedCut> = {}): UploadedCut => ({
  id: "cut-1", title: "t", seconds: 6, mode: "music", stage: "cut_review", preview: "ws/x/reels/r/v1.mp4", final: "ws/x/reels/r/v1.mp4", mediaId: "m1",
  note: "", changesRequested: false, clips: { list: [{ assetId: A, in: 0, dur: 6, speed: 1 }], ...clips }, ...over,
});

describe("when a queued accept counts", () => {
  it("counts while the render it waits for is in flight, and not against another render or an accepted one", () => {
    expect(pendingQueue(queue(), render(), now)).toEqual(queue());
    expect(pendingQueue(queue(), render({ jobId: "j2" }), now)).toBe(null);
    expect(pendingQueue(queue(), render({ accept: true }), now)).toBe(null);
    expect(pendingQueue(null, render(), now)).toBe(null);
  });

  it("counts for a few minutes after its render landed, then reads as stalled", () => {
    expect(pendingQueue(queue({ landedAt: ago(60_000) }), null, now)).not.toBe(null);
    expect(pendingQueue(queue({ landedAt: ago(QUEUE_START_MS + 1) }), null, now)).toBe(null);
    expect(queueStalled(queue({ landedAt: ago(QUEUE_START_MS + 1) }), null, now)).toBe(true);
    // Not landed and nothing rendering: its render is gone (failed or replaced), nothing to wait for and nothing stalled.
    expect(pendingQueue(queue(), null, now)).toBe(null);
    expect(queueStalled(queue(), null, now)).toBe(false);
  });

  it("is stamped when its own render lands, and dropped for any other", () => {
    expect(landedQueue(queue(), "j1", now)).toEqual({ ...queue(), landedAt: now.toISOString() });
    expect(landedQueue(queue(), "j2", now)).toBe(null);
    expect(landedQueue(queue({ landedAt: ago(1000) }), "j1", now)).toBe(null);
  });

  it("makes the cut finishing, as an accepted render does", () => {
    expect(finishing(render(), queue(), now)).toBe(true);
    expect(finishing(render({ accept: true }), null, now)).toBe(true);
    expect(finishing(render(), null, now)).toBe(false);
    expect(acceptFinishing(cut({ render: render(), queuedAccept: queue() }), now)).toBe(true);
    expect(acceptFinishing(cut({ render: render({ requestedAt: ago(31 * 60_000) }), queuedAccept: queue() }), now)).toBe(false);
  });
});

describe("the clip render under a queued accept", () => {
  const done = { key: "ws/x/reels/r/v2.mp4", mediaId: "m2", seconds: 3, computeSeconds: 10, now };

  it("lands: the new video is in, the cut stays in review with the queue stamped for the accept render", () => {
    const next = landRender({ cut: cut({ render: render(), queuedAccept: queue() }, { hook: "New words" }), history: [], version: 1 }, done);
    expect(next.cut.stage).toBe("cut_review");
    expect(next.cut.hook).toBe("New words");
    expect(next.cut.clips).toMatchObject({ render: null, list: render().list, queuedAccept: { ...queue(), landedAt: now.toISOString() } });
    expect(queuedAccept(next.cut, new Date(now.getTime() + 1000))).not.toBe(null);
    expect(acceptFinishing(next.cut, new Date(now.getTime() + 1000))).toBe(true);
  });

  it("lands without the queue when the cut was sent back meanwhile, or the queue waits for another render", () => {
    const sentBack = landRender({ cut: cut({ render: render(), queuedAccept: queue() }, { changesRequested: true, note: "No" }), history: [], version: 1 }, done);
    expect(sentBack.cut.clips!.queuedAccept).toBeUndefined();
    const other = landRender({ cut: cut({ render: render(), queuedAccept: queue({ afterJob: "j0" }) }), history: [], version: 1 }, done);
    expect(other.cut.clips!.queuedAccept).toBeUndefined();
  });

  it("fails: the queue is dropped, the old video stays and the cut is back in review with the render error", () => {
    const failed = failRender(cut({ render: render(), queuedAccept: queue() }, { hook: "New words" }), "Your edit could not be rendered.", 3, now);
    expect(failed.clips!.queuedAccept).toBeUndefined();
    expect(failed.preview).toBe("ws/x/reels/r/v1.mp4");
    expect(failed.hook).toBe("New words");
    expect(acceptFinishing(failed, now)).toBe(false);
    expect(renderState(failed, now)).toEqual({ rendering: null, renderError: "Your edit could not be rendered." });
  });

  it("says so when the accept render never started after the edit landed", () => {
    const stalled = cut({ render: null, queuedAccept: queue({ landedAt: ago(QUEUE_START_MS + 1000) }) });
    expect(acceptFinishing(stalled, now)).toBe(false);
    expect(renderState(stalled, now)).toEqual({ rendering: null, renderError: ACCEPT_NOT_FINISHED });
  });
});

describe("which page lists a cut", () => {
  type Listed = Pick<ReelCutView, "stage" | "changesRequested" | "finishing">;
  const inReview: Listed = { stage: "cut_review", changesRequested: false, finishing: false };
  const accepted: Listed = { stage: "cut_review", changesRequested: false, finishing: true };
  const sentBack: Listed = { stage: "cut_review", changesRequested: true, finishing: false };
  const final: Listed = { stage: "final_review", changesRequested: false, finishing: false };
  const scheduled: Listed = { stage: "scheduled", changesRequested: false, finishing: false };

  it("takes an accepted cut being finished out of Review and edit and the Claude queue, into Final review", () => {
    expect(listedOn("cuts", inReview)).toBe(true);
    expect(listedOn("cuts", accepted)).toBe(false);
    expect(listedOn("cuts", sentBack)).toBe(false);
    expect(listedOn("claude", sentBack)).toBe(true);
    expect(listedOn("claude", accepted)).toBe(false);
    expect(claudeQueueCount([inReview, accepted, sentBack, { ...accepted, changesRequested: true }])).toBe(1);
    expect(listedOn("final", accepted)).toBe(true);
    expect(listedOn("final", inReview)).toBe(false);
    expect(listedOn("final", final)).toBe(true);
    expect(listedOn("final", scheduled)).toBe(true);
  });

  it("cannot open one being finished; lists it first in Final review", () => {
    expect(canOpen(accepted)).toBe(false);
    expect(canOpen(final)).toBe(true);
    const order = [scheduled, final, accepted].sort((a, b) => stageOrder("final", a) - stageOrder("final", b));
    expect(order).toEqual([accepted, final, scheduled]);
  });
});
