/**
 * The decisions behind scripts/migrate-local-review.ts, the one-time move of every cut in the owner's local
 * review.json files into `reel_cuts` rows (the one record of review state). Pure: no disk, no database.
 *
 * For each disk cut, against its row (found by brand, job and cut id), if any:
 *   - no row: create one (its preview, and final if any, uploaded). A cut on the manifest's `deleted` list gets
 *     no new row: it is skipped.
 *   - a row: set its `local` paths, and copy the state fields the earlier one-time push (push-local-cuts) did not
 *     carry. A field the row already holds with a different non-empty value is kept when the row is newer than
 *     the disk cut's `updatedAt` (reported). Fields that push did carry (stage, note, changes requested, caption,
 *     title, length, mode) are taken from disk only when the disk cut is newer than the row.
 *   - a row for a cut on the `deleted` list: marked deleted (status), with its local paths.
 * Running it again changes nothing that is already in place.
 */
import type { ReelCut } from "./store";
import type { FileStamp, LocalFiles, UploadedCut } from "./stores/types";
import { applyChanges, same, type FieldChange } from "./sync-plan";

/** State the earlier push did not carry: copied unless the row has its own newer value. */
export const UNPUSHED_FIELDS = [
  "hookOptions", "hook", "hookBurned", "hookSeconds", "hookPos", "clipNotes", "edits", "approval", "script", "voiceScript",
  "scheduledFor", "postId", "trial", "placement", "collaborators", "userTags", "coverAt", "choicesSavedAt", "coverConfirmedAt",
] as const satisfies readonly (keyof ReelCut)[];

/** State the earlier push carried: the disk value wins only when the disk cut is newer than the row. */
export const PUSHED_FIELDS = ["stage", "note", "changesRequested", "caption", "title", "seconds", "mode"] as const satisfies readonly (keyof ReelCut)[];

/** Paths: always the disk's (they only describe where the files are). */
export const LOCAL_PATH_FIELDS = ["preview", "final", "edl", "original", "voiceover"] as const satisfies readonly (keyof ReelCut)[];

type Field = (typeof UNPUSHED_FIELDS)[number] | (typeof PUSHED_FIELDS)[number] | (typeof LOCAL_PATH_FIELDS)[number];

export interface KeptField {
  field: Field;
  disk: unknown;
  row: unknown;
  why: string;
}

export type MigrateAction = "create" | "update" | "none" | "mark-deleted" | "skip";

export interface CutMigration {
  action: MigrateAction;
  /** Fields to write on the row (paths go to `cut.local` through `applyChanges`). */
  changes: FieldChange[];
  kept: KeptField[];
  reason?: string;
}

export const isEmpty = (v: unknown): boolean =>
  v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);

const time = (iso: string | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : -Infinity;
};

/** What the row holds for a field, in review.json terms (paths from `cut.local`). */
function rowValue(cut: UploadedCut, field: Field): unknown {
  if ((LOCAL_PATH_FIELDS as readonly string[]).includes(field)) return (cut.local as Record<string, unknown> | undefined)?.[field];
  return (cut as unknown as Record<string, unknown>)[field];
}

export function planCutMigration(input: {
  disk: ReelCut;
  /** The cut is on the manifest's `deleted` list. */
  onDeletedList: boolean;
  row: { cut: UploadedCut; updatedAt: Date; status: string } | null;
}): CutMigration {
  const { disk, row } = input;
  if (!row) {
    if (input.onDeletedList) return { action: "skip", changes: [], kept: [], reason: "deleted on disk and never in the cloud" };
    if (!disk.preview) return { action: "skip", changes: [], kept: [], reason: "no preview file named" };
    const changes = [...LOCAL_PATH_FIELDS, ...PUSHED_FIELDS, ...UNPUSHED_FIELDS].filter((f) => disk[f] !== undefined).map((f) => ({ field: f, value: disk[f] }));
    return { action: "create", changes, kept: [] };
  }
  if (row.status === "pending") return { action: "skip", changes: [], kept: [], reason: "a connector upload of this cut is still in progress" };

  const rowNewer = row.updatedAt.getTime() > time(disk.updatedAt);
  const changes: FieldChange[] = [];
  const kept: KeptField[] = [];
  for (const f of LOCAL_PATH_FIELDS) {
    if (disk[f] !== undefined && !same(disk[f], rowValue(row.cut, f))) changes.push({ field: f, value: disk[f] });
  }
  for (const f of UNPUSHED_FIELDS) {
    const d = disk[f];
    const r = rowValue(row.cut, f);
    if (isEmpty(d) || same(d, r)) continue;
    if (!isEmpty(r) && rowNewer) {
      kept.push({ field: f, disk: d, row: r, why: "the row has its own value and is newer" });
      continue;
    }
    changes.push({ field: f, value: d });
  }
  for (const f of PUSHED_FIELDS) {
    const d = disk[f];
    const r = rowValue(row.cut, f);
    if (d === undefined || same(d, r) || (isEmpty(d) && isEmpty(r))) continue;
    if (rowNewer) {
      kept.push({ field: f, disk: d, row: r, why: "the row is newer" });
      continue;
    }
    changes.push({ field: f, value: d });
  }
  if (input.onDeletedList) return { action: row.status === "deleted" && changes.length === 0 ? "none" : "mark-deleted", changes, kept };
  if (row.status === "deleted") return { action: "skip", changes: [], kept, reason: "deleted in the cloud, but still listed on disk" };
  return { action: changes.length ? "update" : "none", changes, kept };
}

/** The cut to store for a new row, before its files are uploaded (`preview` is set to the key by the caller). */
export function newRowCut(disk: ReelCut, changes: FieldChange[]): UploadedCut {
  const empty: UploadedCut = { id: disk.id, title: disk.title || disk.id, seconds: disk.seconds, mode: disk.mode ?? "music", stage: disk.stage, preview: "" };
  return applyChanges(empty, changes).cut;
}

export type FileStep = "upload" | "adopt" | "none" | "missing" | "drop";

/**
 * What to do with one of the cut's files. `stamp` is the disk file (null when not named or not there);
 * `keySize` the size of the file the row's current key holds (null when unknown or no key).
 *   upload: the cloud copy is not this file.
 *   adopt:  the cloud copy is this file (uploaded by the earlier push): record its stamp, no upload.
 *   drop:   (final only) the row's `final` is the connector's stand-in (the preview key) but the disk cut has no
 *           finished file yet: the row's `final` goes, so accepting it hands it to the editor as on disk.
 */
export function planFile(input: {
  which: "preview" | "final";
  path: string | undefined;
  stamp: { size: number; mtimeMs: number } | null;
  local: LocalFiles | undefined;
  rowCut: UploadedCut | null;
  keySize: number | null;
}): FileStep {
  const { which, path, stamp, local, rowCut } = input;
  if (!path) {
    const standIn = which === "final" && rowCut?.final && rowCut.final === rowCut.preview && ["cut_review", "voiceover", "editing"].includes(rowCut.stage);
    return standIn ? "drop" : "none";
  }
  if (!stamp || stamp.size === 0) return "missing";
  const last: FileStamp | undefined = local?.uploaded?.[which];
  if (last && last.path === path && last.size === stamp.size && last.mtimeMs === stamp.mtimeMs) return "none";
  if (!last && input.keySize !== null && input.keySize === stamp.size) return "adopt";
  return "upload";
}
