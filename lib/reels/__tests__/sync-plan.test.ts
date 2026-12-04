import { describe, expect, it } from "vitest";
import type { ReelCut, ReelManifest } from "../store";
import type { UploadedCut } from "../stores/types";
import { FIELD_OWNER, SYNC_FIELDS, applyChanges, hasUnpushed, manifestCutOf, needsUpload, planCutPush, planJobPush, pullManifest, same } from "../sync-plan";

const cut = (over: Partial<ReelCut> = {}): ReelCut => ({ id: "a", title: "A", seconds: 30, mode: "music", stage: "cut_review", preview: "previews/a.mp4", ...over });
const plan = (base: Partial<ReelCut> | null, session: Partial<ReelCut>, row: Partial<ReelCut>) =>
  planCutPush({ base: base ? cut(base) : undefined, session: cut(session), row: cut(row) });
const fields = (p: ReturnType<typeof planCutPush>) => Object.fromEntries(p.changes.map((c) => [c.field, c.value]));

describe("same", () => {
  it("compares values whatever their key order, and tells missing from empty", () => {
    expect(same({ x: 1, y: 2 }, { y: 2, x: 1 })).toBe(true);
    expect(same([{ a: 1 }], [{ a: 1 }])).toBe(true);
    expect(same(undefined, "")).toBe(false);
    expect(same({ a: undefined, b: 1 }, { b: 1 })).toBe(true);
  });
});

describe("FIELD_OWNER", () => {
  it("names an owner for every synced field, as the brief's table says", () => {
    expect(Object.keys(FIELD_OWNER).sort()).toEqual([...SYNC_FIELDS].sort());
    for (const f of ["note", "clipNotes", "changesRequested", "caption", "hook", "hookSeconds", "hookPos", "edits", "approval"] as const) expect(FIELD_OWNER[f]).toBe("reviewer");
    for (const f of ["final", "hookBurned", "edl", "preview", "seconds", "title", "hookOptions", "script"] as const) expect(FIELD_OWNER[f]).toBe("editor");
    expect(FIELD_OWNER.stage).toBe("stage");
    expect(FIELD_OWNER.coverAt).toBe("cover");
  });
});

describe("planCutPush (three-way, per field)", () => {
  it("applies only what the session changed since the pull", () => {
    const p = plan({ caption: "old" }, { caption: "old", final: "finals/a.mp4", hookBurned: "Hi" }, { caption: "reviewer's" });
    expect(fields(p)).toEqual({ final: "finals/a.mp4", hookBurned: "Hi" });
    expect(p.conflicts).toEqual([]);
    expect(p.action).toBe("update");
  });

  it("does nothing when the session changed nothing, or already matches the row", () => {
    expect(plan({ note: "x" }, { note: "x" }, { note: "y" }).action).toBe("none");
    expect(plan({ note: "x" }, { note: "y" }, { note: "y" }).action).toBe("none");
  });

  it("takes a removal as a change", () => {
    const p = plan({ hook: "Hi" }, {}, { hook: "Hi" });
    expect(p.changes).toEqual([{ field: "hook", value: undefined }]);
  });

  it("lets the row win reviewer fields both sides changed, and reports it", () => {
    const p = plan({ caption: "base" }, { caption: "editor's" }, { caption: "reviewer's" });
    expect(p.changes).toEqual([]);
    expect(p.conflicts).toEqual([{ field: "caption", base: "base", session: "editor's", row: "reviewer's", winner: "row" }]);
  });

  it("lets the session win editor fields both sides changed", () => {
    const p = plan({ title: "base" }, { title: "editor's" }, { title: "other" });
    expect(fields(p)).toEqual({ title: "editor's" });
    expect(p.conflicts[0]).toMatchObject({ field: "title", winner: "session" });
  });

  it("lets the editor's stage moves win, and the reviewer's otherwise", () => {
    // The editor finished: editing -> final_review, while the reviewer also touched the stage.
    expect(fields(plan({ stage: "editing" }, { stage: "final_review" }, { stage: "cut_review" }))).toEqual({ stage: "final_review" });
    // The editor sent a revised cut back to review.
    expect(fields(plan({ stage: "editing" }, { stage: "cut_review" }, { stage: "final_review" }))).toEqual({ stage: "cut_review" });
    // The session wrote "scheduled" while the reviewer unscheduled it: the row wins.
    const p = plan({ stage: "final_review" }, { stage: "scheduled" }, { stage: "editing" });
    expect(p.changes).toEqual([]);
    expect(p.conflicts[0]).toMatchObject({ field: "stage", winner: "row" });
  });

  it("lets the editor's cover suggestion win until the reviewer confirmed one", () => {
    expect(fields(plan({ coverAt: 1 }, { coverAt: 2 }, { coverAt: 3 }))).toEqual({ coverAt: 2 });
    const confirmed = plan({ coverAt: 1 }, { coverAt: 2 }, { coverAt: 3, approval: { when: "2026-12-10T09:00:00Z", mode: "normal", coverAt: 3 } });
    expect(confirmed.changes).toEqual([]);
    expect(confirmed.conflicts[0]).toMatchObject({ field: "coverAt", winner: "row" });
    expect(plan({ coverAt: 1 }, { coverAt: 2 }, { coverAt: 3, stage: "scheduled" }).conflicts[0]).toMatchObject({ winner: "row" });
  });

  it("keeps a reviewer's new note a request: the session's 'changes done' does not clear it", () => {
    const p = plan({ note: "shorter", changesRequested: true }, { note: "", changesRequested: false, preview: "previews/a2.mp4" }, { note: "shorter\nbrighter", changesRequested: true });
    expect(fields(p)).toEqual({ preview: "previews/a2.mp4" });
    expect(p.conflicts.map((c) => [c.field, c.winner])).toEqual([["note", "row"], ["changesRequested", "row"]]);
  });

  it("without a base, treats every difference as a conflict decided by its owner", () => {
    const p = planCutPush({ session: cut({ caption: "file", title: "file" }), row: cut({ caption: "row", title: "row" }) });
    expect(fields(p)).toEqual({ title: "file" });
    expect(p.conflicts.map((c) => c.field).sort()).toEqual(["caption", "title"]);
  });

  it("creates a row for a cut with none, and leaves one deleted in review alone", () => {
    const created = planCutPush({ session: cut({ caption: "c" }) });
    expect(created.action).toBe("create");
    expect(fields(created)).toMatchObject({ title: "A", stage: "cut_review", preview: "previews/a.mp4", caption: "c" });
    expect(planCutPush({ session: cut(), row: cut(), rowDeleted: true }).action).toBe("deleted-in-review");
  });
});

describe("planJobPush", () => {
  const manifest = (cuts: ReelCut[]): ReelManifest => ({ job: "demo", brand: "personal", cuts });
  it("plans each cut, reports cuts removed from the file, and says when there is work to push", () => {
    const base = manifest([cut({ id: "a" }), cut({ id: "gone" })]);
    const session = manifest([cut({ id: "a", caption: "new" }), cut({ id: "b" })]);
    const rows = new Map([["a", { cut: cut({ id: "a" }), deleted: false }], ["gone", { cut: cut({ id: "gone" }), deleted: false }]]);
    const p = planJobPush(base, session, rows);
    expect(p.cuts.map((c) => [c.id, c.action])).toEqual([["a", "update"], ["b", "create"]]);
    expect(p.removed).toEqual(["gone"]);
    expect(hasUnpushed(p)).toBe(true);
    expect(hasUnpushed(planJobPush(base, base, rows))).toBe(false);
  });
});

describe("manifestCutOf and applyChanges", () => {
  const stored: UploadedCut = {
    id: "a", title: "A", seconds: 30, mode: "music", stage: "cut_review", preview: "ws/k1.mp4", final: "ws/k1.mp4", mediaId: "m1", caption: "c",
    local: { preview: "previews/a.mp4", edl: "edl/a.tsv", uploaded: { preview: { path: "previews/a.mp4", size: 3, mtimeMs: 1 } } },
  };
  it("writes paths from `local`, never keys or internal fields", () => {
    const m = manifestCutOf({ cutId: "a", cut: stored, updatedAt: new Date("2026-12-01T00:00:00Z") });
    expect(m).toEqual({ id: "a", title: "A", seconds: 30, mode: "music", stage: "cut_review", preview: "previews/a.mp4", edl: "edl/a.tsv", caption: "c", updatedAt: "2026-12-01T00:00:00.000Z" });
  });

  it("puts paths in `local`, state on the cut, and takes the cloud final away with a removed final path", () => {
    const withFinal: UploadedCut = { ...stored, final: "ws/k2.mp4", finalMediaId: "m2", local: { ...stored.local, final: "finals/a.mp4" } };
    const { cut: next, droppedFinalKey } = applyChanges(withFinal, [
      { field: "preview", value: "previews/a2.mp4" },
      { field: "final", value: undefined },
      { field: "caption", value: undefined },
      { field: "hookBurned", value: "Hi" },
    ]);
    expect(next.local).toMatchObject({ preview: "previews/a2.mp4", edl: "edl/a.tsv" });
    expect(next.local?.final).toBeUndefined();
    expect(next.preview).toBe("ws/k1.mp4");
    expect(next.final).toBeUndefined();
    expect(next.caption).toBeUndefined();
    expect(next.hookBurned).toBe("Hi");
    expect(droppedFinalKey).toBe("ws/k2.mp4");
    // The input is untouched.
    expect(withFinal.local?.final).toBe("finals/a.mp4");
  });
});

describe("needsUpload", () => {
  const local = { uploaded: { preview: { path: "p.mp4", size: 3, mtimeMs: 10 } } };
  it("uploads a new path, a changed file, a failed upload, or one never uploaded", () => {
    expect(needsUpload("p.mp4", { size: 3, mtimeMs: 10 }, local, false, "preview")).toBe(false);
    expect(needsUpload("q.mp4", { size: 3, mtimeMs: 10 }, local, false, "preview")).toBe(true);
    expect(needsUpload("p.mp4", { size: 4, mtimeMs: 10 }, local, false, "preview")).toBe(true);
    expect(needsUpload("p.mp4", { size: 3, mtimeMs: 11 }, local, false, "preview")).toBe(true);
    expect(needsUpload("p.mp4", { size: 3, mtimeMs: 10 }, local, true, "preview")).toBe(true);
    expect(needsUpload("f.mp4", { size: 3, mtimeMs: 10 }, local, false, "final")).toBe(true);
    expect(needsUpload("f.mp4", null, local, false, "final")).toBe(false);
    expect(needsUpload(undefined, null, local, false, "final")).toBe(false);
  });
});

describe("pullManifest", () => {
  it("replaces synced fields from the rows, keeps unknown keys and the editor's order, and never drops an unpushed cut", () => {
    const existing = {
      job: "demo", brand: "personal", story: "keep me",
      cuts: [cut({ id: "b", note: "stale" }), { ...cut({ id: "a" }), editorNote: "mine" }, cut({ id: "new" }), cut({ id: "was-pulled" })],
      deleted: [cut({ id: "old-delete" }), cut({ id: "d" })],
    } as unknown as ReelManifest;
    const base: ReelManifest = { job: "demo", brand: "personal", cuts: [cut({ id: "a" }), cut({ id: "b" }), cut({ id: "was-pulled" })] };
    const { manifest, keptUnpushed } = pullManifest({
      job: "demo", brand: "personal", existing, base,
      ready: [cut({ id: "a", caption: "from row" }), cut({ id: "b" }), cut({ id: "c" })],
      deleted: [cut({ id: "d" })],
    });
    expect(manifest.cuts.map((c) => c.id)).toEqual(["b", "a", "c", "new"]);
    expect(manifest.cuts[0].note).toBeUndefined();
    expect(manifest.cuts[1]).toMatchObject({ caption: "from row", editorNote: "mine" });
    expect((manifest as unknown as { story: string }).story).toBe("keep me");
    expect(manifest.deleted?.map((c) => c.id)).toEqual(["d", "old-delete"]);
    expect(keptUnpushed).toEqual(["new"]);
  });
});
