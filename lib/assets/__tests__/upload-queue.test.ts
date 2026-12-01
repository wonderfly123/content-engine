import { describe, expect, it } from "vitest";
import { applyLookup, HASH_FIRST_MAX_BYTES, heldLine, release, resolveHeld, summarise, toStart, type QueueEntry } from "../upload-queue";

const e = (id: string, over: Partial<QueueEntry> = {}): QueueEntry => ({ id, status: "staged", size: 1000, uploaded: 0, ...over });
const M1 = "a".repeat(32);
const M2 = "b".repeat(32);
const M3 = "c".repeat(32);

describe("release (Upload pressed)", () => {
  it("sends small staged files to checking and big ones straight to the queue", () => {
    const out = release([e("a"), e("big", { size: HASH_FIRST_MAX_BYTES + 1 }), e("done", { status: "done" })]);
    expect(out.map((q) => q.status)).toEqual(["checking", "queued", "done"]);
  });
});

describe("applyLookup", () => {
  const checking = [e("a", { status: "checking" }), e("b", { status: "checking" }), e("c", { status: "checking" }), e("d", { status: "checking" }), e("up", { status: "uploading" })];
  const hashed = { a: M1, b: M2, c: M3, d: null };

  it("holds a file the library has and one deleted before, queues the rest, and leaves other entries alone", () => {
    const out = applyLookup(checking, hashed, { found: [{ md5: M1, assetId: "asset-1", title: "Beach day" }], deleted: [M2] });
    expect(out.map((q) => q.status)).toEqual(["held", "held", "queued", "queued", "uploading"]);
    expect(out[0].notice).toEqual({ kind: "in_library", assetId: "asset-1", title: "Beach day" });
    expect(out[1].notice).toEqual({ kind: "deleted_before" });
    expect(out[2]).toMatchObject({ md5: M3, status: "queued" });
    expect(out[3].md5).toBeNull();
  });

  it("uploads everything when the lookup failed", () => {
    expect(applyLookup(checking, hashed, null).map((q) => q.status)).toEqual(["queued", "queued", "queued", "queued", "uploading"]);
  });

  it("prefers 'in the library' when a fingerprint is on both answers", () => {
    const out = applyLookup([e("a", { status: "checking" })], { a: M1 }, { found: [{ md5: M1, assetId: "x", title: "t" }], deleted: [M1] });
    expect(out[0].notice?.kind).toBe("in_library");
  });
});

describe("skip / upload anyway", () => {
  const held = applyLookup([e("a", { status: "checking" }), e("b", { status: "checking" }), e("c", { status: "checking" })], { a: M1, b: M2, c: M3 }, { found: [{ md5: M1, assetId: "1", title: "x" }, { md5: M2, assetId: "2", title: "y" }], deleted: [M3] });

  it("skips or queues one file, only if it is held", () => {
    expect(resolveHeld(held, "skip", ["a"]).map((q) => q.status)).toEqual(["skipped", "held", "held"]);
    expect(resolveHeld(held, "upload", ["b"]).map((q) => q.status)).toEqual(["held", "queued", "held"]);
    expect(resolveHeld([e("z", { status: "uploading" })], "skip", ["z"])[0].status).toBe("uploading");
  });

  it("skips or queues them all", () => {
    expect(resolveHeld(held, "skip").map((q) => q.status)).toEqual(["skipped", "skipped", "skipped"]);
    const queued = resolveHeld(held, "upload");
    expect(queued.map((q) => q.status)).toEqual(["queued", "queued", "queued"]);
    expect(toStart(queued, 2)).toEqual(["a", "b"]);
  });

  it("says how many are held, one line", () => {
    expect(heldLine(held)).toBe("2 already in the library · 1 you deleted before");
    expect(heldLine(resolveHeld(held, "skip"))).toBeNull();
  });
});

describe("summarise with held and skipped files", () => {
  it("is not finished while a choice is waiting, and skipped files are neither failures nor bytes to send", () => {
    const q = [e("a", { status: "done" }), e("b", { status: "held", notice: { kind: "deleted_before" } }), e("c", { status: "skipped" })];
    const s = summarise(q);
    expect(s).toMatchObject({ waiting: 1, skipped: 1, finished: false, percent: 50 });
    expect(s.line).toBe("1 of 2 added · 1 skipped");
    expect(summarise(resolveHeld(q, "skip")).finished).toBe(true);
  });
});
