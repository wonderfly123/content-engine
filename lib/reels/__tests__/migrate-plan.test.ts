import { describe, expect, it } from "vitest";
import { isEmpty, newRowCut, planCutMigration, planFile } from "../migrate-plan";
import type { ReelCut } from "../store";
import type { UploadedCut } from "../stores/types";

const disk = (over: Partial<ReelCut> = {}): ReelCut => ({ id: "a", title: "A", seconds: 30, mode: "music", stage: "cut_review", preview: "previews/a.mp4", updatedAt: "2026-12-01T10:00:00Z", ...over });
const stored = (over: Partial<UploadedCut> = {}): UploadedCut => ({ id: "a", title: "A", seconds: 30, mode: "music", stage: "cut_review", preview: "ws/k.mp4", final: "ws/k.mp4", hook: "", hookBurned: "", ...over });
const OLDER = new Date("2026-11-30T00:00:00Z");
const NEWER = new Date("2026-12-03T00:00:00Z");
const fields = (p: ReturnType<typeof planCutMigration>) => Object.fromEntries(p.changes.map((c) => [c.field, c.value]));

describe("isEmpty", () => {
  it("counts missing, empty text, empty lists and empty objects as empty, and 0 or false as values", () => {
    for (const v of [undefined, null, "", [], {}]) expect(isEmpty(v)).toBe(true);
    for (const v of [0, false, "x", [1], { a: 1 }]) expect(isEmpty(v)).toBe(false);
  });
});

describe("planCutMigration", () => {
  it("creates a row for a cut that has none, with every field it has", () => {
    const p = planCutMigration({ disk: disk({ final: "finals/a.mp4", hook: "Hi", caption: "c", postId: "p1" }), onDeletedList: false, row: null });
    expect(p.action).toBe("create");
    expect(fields(p)).toMatchObject({ preview: "previews/a.mp4", final: "finals/a.mp4", hook: "Hi", caption: "c", postId: "p1", stage: "cut_review" });
  });

  it("skips a deleted cut that never had a row, and a cut whose connector upload is in flight", () => {
    expect(planCutMigration({ disk: disk(), onDeletedList: true, row: null })).toMatchObject({ action: "skip" });
    expect(planCutMigration({ disk: disk(), onDeletedList: false, row: { cut: stored(), updatedAt: NEWER, status: "pending" } })).toMatchObject({ action: "skip" });
  });

  it("sets the local paths and copies what the push did not carry when the row's value is empty", () => {
    const p = planCutMigration({
      disk: disk({ edl: "edl/a.tsv", hook: "Hi", hookBurned: "Hi", hookOptions: ["Hi", "Yo"], clipNotes: [{ clip: 1, file: "f.mov", from: 0, to: 1, at: 0, until: 1, whole: true, text: "x" }] }),
      onDeletedList: false,
      row: { cut: stored(), updatedAt: NEWER, status: "ready" },
    });
    expect(p.action).toBe("update");
    expect(fields(p)).toMatchObject({ preview: "previews/a.mp4", edl: "edl/a.tsv", hook: "Hi", hookBurned: "Hi", hookOptions: ["Hi", "Yo"] });
    expect(p.kept).toEqual([]);
  });

  it("keeps a row value that differs when the row is newer, and takes the disk's when the disk is newer", () => {
    const row = { cut: stored({ hook: "Row text", coverAt: 4 }), updatedAt: NEWER, status: "ready" };
    const newerRow = planCutMigration({ disk: disk({ hook: "Disk text", coverAt: 2 }), onDeletedList: false, row });
    expect(fields(newerRow).hook).toBeUndefined();
    expect(newerRow.kept.map((k) => k.field).sort()).toEqual(["coverAt", "hook"]);
    const newerDisk = planCutMigration({ disk: disk({ hook: "Disk text", updatedAt: "2026-12-05T00:00:00Z" }), onDeletedList: false, row });
    expect(fields(newerDisk).hook).toBe("Disk text");
  });

  it("takes the fields the push carried from disk only when the disk is newer", () => {
    const row = { cut: stored({ note: "row note", stage: "final_review" }), updatedAt: NEWER, status: "ready" };
    const older = planCutMigration({ disk: disk({ note: "disk note", stage: "editing" }), onDeletedList: false, row });
    expect(fields(older)).toEqual({ preview: "previews/a.mp4" });
    expect(older.kept.map((k) => k.field).sort()).toEqual(["note", "stage"]);
    const newer = planCutMigration({ disk: disk({ note: "disk note", stage: "editing" }), onDeletedList: false, row: { ...row, updatedAt: OLDER } });
    expect(fields(newer)).toMatchObject({ note: "disk note", stage: "editing" });
    // Missing and empty are the same: nothing to report.
    expect(planCutMigration({ disk: disk({ note: "" }), onDeletedList: false, row: { cut: stored(), updatedAt: NEWER, status: "ready" } }).kept).toEqual([]);
  });

  it("marks a row deleted for a cut on the deleted list, and is idempotent", () => {
    const row = { cut: stored({ local: { preview: "previews/a.mp4" } }), updatedAt: NEWER, status: "ready" };
    expect(planCutMigration({ disk: disk(), onDeletedList: true, row }).action).toBe("mark-deleted");
    expect(planCutMigration({ disk: disk(), onDeletedList: true, row: { ...row, status: "deleted" } }).action).toBe("none");
    // Run again after an update: nothing left to change.
    const applied = { cut: stored({ local: { preview: "previews/a.mp4", edl: "edl/a.tsv" }, hook: "Hi" }), updatedAt: NEWER, status: "ready" };
    expect(planCutMigration({ disk: disk({ edl: "edl/a.tsv", hook: "Hi" }), onDeletedList: false, row: applied })).toMatchObject({ action: "none", changes: [] });
  });

  it("leaves a cut deleted in the cloud alone", () => {
    expect(planCutMigration({ disk: disk(), onDeletedList: false, row: { cut: stored(), updatedAt: NEWER, status: "deleted" } }).action).toBe("skip");
  });
});

describe("newRowCut", () => {
  it("builds the stored cut with paths in `local`", () => {
    const p = planCutMigration({ disk: disk({ final: "finals/a.mp4", caption: "c" }), onDeletedList: false, row: null });
    const c = newRowCut(disk({ final: "finals/a.mp4" }), p.changes);
    expect(c).toMatchObject({ id: "a", preview: "", caption: "c", local: { preview: "previews/a.mp4", final: "finals/a.mp4" } });
    expect(c.final).toBeUndefined();
  });
});

describe("planFile", () => {
  const stamp = { size: 100, mtimeMs: 5 };
  it("adopts a file the earlier push already uploaded (same size), uploads otherwise", () => {
    expect(planFile({ which: "preview", path: "previews/a.mp4", stamp, local: undefined, rowCut: stored(), keySize: 100 })).toBe("adopt");
    expect(planFile({ which: "preview", path: "previews/a.mp4", stamp, local: undefined, rowCut: stored(), keySize: 99 })).toBe("upload");
    expect(planFile({ which: "final", path: "finals/a.mp4", stamp, local: undefined, rowCut: null, keySize: null })).toBe("upload");
  });

  it("does nothing once the file is recorded as uploaded, and reports a missing file", () => {
    const local = { uploaded: { preview: { path: "previews/a.mp4", ...stamp } } };
    expect(planFile({ which: "preview", path: "previews/a.mp4", stamp, local, rowCut: stored(), keySize: 100 })).toBe("none");
    expect(planFile({ which: "preview", path: "previews/a.mp4", stamp: { size: 101, mtimeMs: 6 }, local, rowCut: stored(), keySize: 100 })).toBe("upload");
    expect(planFile({ which: "preview", path: "previews/a.mp4", stamp: null, local, rowCut: stored(), keySize: 100 })).toBe("missing");
  });

  it("drops the connector's stand-in final for a cut with no finished file yet, but not once it is in final review", () => {
    expect(planFile({ which: "final", path: undefined, stamp: null, local: undefined, rowCut: stored(), keySize: null })).toBe("drop");
    expect(planFile({ which: "final", path: undefined, stamp: null, local: undefined, rowCut: stored({ stage: "final_review" }), keySize: null })).toBe("none");
    expect(planFile({ which: "final", path: undefined, stamp: null, local: undefined, rowCut: stored({ final: "ws/other.mp4" }), keySize: null })).toBe("none");
  });
});
