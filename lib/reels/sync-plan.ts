/**
 * The decisions behind scripts/reel-sync.ts, which keeps `<job>/_cuts/review.json` as a WORKING COPY of the
 * review state held in `reel_cuts` rows (the one record). Pure: no disk, no database.
 *
 *   pull  writes review.json from the rows (state from the row, paths from `cut.local`) and a base snapshot
 *         (review.base.json) of exactly what was written.
 *   push  compares, per cut and per field, the session's file with the base and with the row (three-way):
 *         only fields the session changed since the pull are applied. When the row changed the same field
 *         meanwhile, the owner of the field wins (FIELD_OWNER below) and the conflict is reported.
 */
import type { ReelCut, ReelManifest, ReelStage } from "./store";
import type { LocalFiles, UploadedCut } from "./stores/types";

/** Every review.json cut field a sync carries, in the documented order (`id` and `updatedAt` are not synced). */
export const SYNC_FIELDS = [
  "title", "seconds", "mode", "stage", "preview", "edl", "final", "script", "caption", "voiceover", "note", "clipNotes",
  "changesRequested", "edits", "coverAt", "hookOptions", "hook", "hookBurned", "hookSeconds", "hookPos", "original",
  "approval", "scheduledFor", "postId", "trial", "placement", "collaborators", "userTags", "voiceScript", "choicesSavedAt", "coverConfirmedAt",
] as const satisfies readonly (keyof ReelCut)[];
export type SyncField = (typeof SYNC_FIELDS)[number];

/** Fields whose value in review.json is a path relative to `_cuts`; on the row they live in `cut.local`. */
export const PATH_FIELDS = ["preview", "final", "edl", "voiceover", "original"] as const satisfies readonly SyncField[];
type PathField = (typeof PATH_FIELDS)[number];
const isPath = (f: SyncField): f is PathField => (PATH_FIELDS as readonly string[]).includes(f);

/**
 * Who wins when the session and the row both changed a field since the pull.
 *   reviewer: the row wins (what the reviewer did in the app stands).
 *   editor:   the session wins (the editor's file is newer work).
 *   stage:    the session wins for the transitions an editor makes (from editing or the first review back to
 *             cut_review, or on to final_review); the row wins for any other.
 *   cover:    the session's suggestion wins unless the reviewer confirmed a cover (an approval, or scheduled).
 */
export type FieldOwner = "reviewer" | "editor" | "stage" | "cover";
export const FIELD_OWNER: Record<SyncField, FieldOwner> = {
  note: "reviewer", clipNotes: "reviewer", changesRequested: "reviewer", caption: "reviewer", hook: "reviewer", hookSeconds: "reviewer",
  hookPos: "reviewer", edits: "reviewer", approval: "reviewer", voiceScript: "reviewer", mode: "reviewer", voiceover: "reviewer",
  original: "reviewer", scheduledFor: "reviewer", postId: "reviewer", trial: "reviewer", placement: "reviewer", collaborators: "reviewer", userTags: "reviewer", choicesSavedAt: "reviewer", coverConfirmedAt: "reviewer",
  final: "editor", hookBurned: "editor", edl: "editor", preview: "editor", seconds: "editor", title: "editor", hookOptions: "editor", script: "editor",
  stage: "stage", coverAt: "cover",
};

/** Canonical JSON (sorted keys), so equal values compare equal whatever their key order. */
function canonical(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}
export const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/** A row as a review.json cut: review state from the row, paths from `cut.local` (never R2 keys). */
export function manifestCutOf(row: { cutId: string; cut: UploadedCut; updatedAt: Date }, stage?: ReelStage): ReelCut {
  const { preview: _key, final: _finalKey, mediaId: _m, finalMediaId: _fm, music: _music, local, cloudStale: _stale, updatedAt: _u, ...state } = row.cut;
  const legacy = state as Record<string, unknown>;
  for (const f of PATH_FIELDS) delete legacy[f];
  const out: ReelCut = { ...state, id: row.cutId, stage: stage ?? state.stage, preview: local?.preview ?? "" };
  if (local?.edl) out.edl = local.edl;
  if (local?.final) out.final = local.final;
  if (local?.voiceover) out.voiceover = local.voiceover;
  if (local?.original) out.original = local.original;
  out.updatedAt = row.updatedAt.toISOString();
  return out;
}

export interface FieldConflict {
  field: SyncField;
  base: unknown;
  session: unknown;
  row: unknown;
  winner: "row" | "session";
}

export interface FieldChange {
  field: SyncField;
  /** undefined: the session removed the field. */
  value: unknown;
}

export type CutAction = "create" | "update" | "none" | "deleted-in-review";

export interface CutPushPlan {
  id: string;
  action: CutAction;
  changes: FieldChange[];
  conflicts: FieldConflict[];
}

const EDITOR_FROM: readonly ReelStage[] = ["editing", "cut_review", "voiceover"];
const EDITOR_TO: readonly ReelStage[] = ["cut_review", "final_review"];

function winnerOf(field: SyncField, base: ReelCut | undefined, session: ReelCut, row: ReelCut): "row" | "session" {
  switch (FIELD_OWNER[field]) {
    case "editor":
      return "session";
    case "reviewer":
      return "row";
    case "stage":
      return EDITOR_TO.includes(session.stage) && (!base || EDITOR_FROM.includes(base.stage)) ? "session" : "row";
    case "cover":
      return row.coverConfirmedAt || row.approval || row.stage === "scheduled" || row.stage === "posted" ? "row" : "session";
  }
}

/**
 * One cut, three ways. `base` is the cut as the last pull wrote it (undefined when it was not in the file then),
 * `session` as the file says now, `row` as the database says now (undefined when there is no row; `rowDeleted`
 * when the row was taken out of review).
 */
export function planCutPush(input: { base?: ReelCut; session: ReelCut; row?: ReelCut; rowDeleted?: boolean }): CutPushPlan {
  const { base, session, row } = input;
  const id = session.id;
  if (input.rowDeleted) return { id, action: "deleted-in-review", changes: [], conflicts: [] };
  if (!row) return { id, action: "create", changes: SYNC_FIELDS.filter((f) => session[f] !== undefined).map((f) => ({ field: f, value: session[f] })), conflicts: [] };

  const changes: FieldChange[] = [];
  const conflicts: FieldConflict[] = [];
  for (const field of SYNC_FIELDS) {
    const b = base?.[field];
    const s = session[field];
    const r = row[field];
    if (base && same(s, b)) continue; // the session did not touch it
    if (same(s, r)) continue; // already what the row says
    if (base && same(r, b)) {
      changes.push({ field, value: s });
      continue;
    }
    // Both changed it (or there is no base to tell): the field's owner wins.
    const winner = winnerOf(field, base, session, row);
    conflicts.push({ field, base: b, session: s, row: r, winner });
    if (winner === "session") changes.push({ field, value: s });
  }
  // A reviewer note that won stays a request: the session's "changes done" does not clear it.
  if (conflicts.some((c) => (c.field === "note" || c.field === "clipNotes") && c.winner === "row")) {
    const at = changes.findIndex((c) => c.field === "changesRequested");
    if (at >= 0) {
      const [dropped] = changes.splice(at, 1);
      conflicts.push({ field: "changesRequested", base: base?.changesRequested, session: dropped.value, row: row.changesRequested, winner: "row" });
    }
  }
  return { id, action: changes.length ? "update" : "none", changes, conflicts };
}

export interface JobPushPlan {
  job: string;
  cuts: CutPushPlan[];
  /** In the base but no longer in the session's cuts: never deleted from the database, only reported. */
  removed: string[];
}

export function planJobPush(base: ReelManifest, session: ReelManifest, rows: Map<string, { cut: ReelCut; deleted: boolean }>): JobPushPlan {
  const baseById = new Map(base.cuts.map((c) => [c.id, c]));
  const sessionIds = new Set(session.cuts.map((c) => c.id));
  const cuts = session.cuts.map((c) => {
    const row = rows.get(c.id);
    return planCutPush({ base: baseById.get(c.id), session: c, row: row?.cut, rowDeleted: row?.deleted });
  });
  return { job: session.job, cuts, removed: base.cuts.filter((c) => !sessionIds.has(c.id)).map((c) => c.id) };
}

/** True when the session holds work a push would send (a pull must not overwrite it). */
export const hasUnpushed = (plan: JobPushPlan): boolean => plan.cuts.some((c) => c.action === "create" || c.action === "update");

/**
 * Pure: the stored cut after the plan's changes. Path fields go to `cut.local`; a removed `final` path also takes
 * the row's cloud `final` away (returned as `droppedFinalKey` for the row's history). `preview`/`final` R2 keys
 * are otherwise left for the upload to replace.
 */
export function applyChanges(stored: UploadedCut, changes: FieldChange[]): { cut: UploadedCut; droppedFinalKey?: string } {
  const cut: UploadedCut = structuredClone(stored);
  const local: LocalFiles = { ...cut.local };
  const state = cut as unknown as Record<string, unknown>;
  let droppedFinalKey: string | undefined;
  for (const { field, value } of changes) {
    // A confirmation is of one frame: a new frame drops it (a confirmation in the same changes comes later and is kept).
    if (field === "coverAt") delete state.coverConfirmedAt;
    if (isPath(field)) {
      const slot = local as Record<string, unknown>;
      if (value === undefined || value === "") delete slot[field];
      else slot[field] = structuredClone(value);
      if (field === "final" && value === undefined && cut.final) {
        if (cut.final !== cut.preview) droppedFinalKey = cut.final;
        delete cut.final;
        delete cut.finalMediaId;
      }
    } else if (value === undefined) delete state[field];
    else state[field] = structuredClone(value);
  }
  cut.local = local;
  return { cut, droppedFinalKey };
}

/** Whether a cut's local `which` file must be uploaded: a different path or file than the last upload, or a failed one. */
export function needsUpload(path: string | undefined, stamp: { size: number; mtimeMs: number } | null, local: LocalFiles | undefined, stale: boolean, which: "preview" | "final"): boolean {
  if (!path || !stamp) return false;
  const last = local?.uploaded?.[which];
  return stale || !last || last.path !== path || last.size !== stamp.size || last.mtimeMs !== stamp.mtimeMs;
}

/**
 * The review.json a pull writes for one job. Each cut starts from the file's own entry (so keys this sync does
 * not know are kept) with every synced field replaced by the row's. Cuts in the file that have no row and were
 * not in the base (new since the last pull, not pushed yet) are kept and reported, so a pull never loses them.
 */
export function pullManifest(input: {
  job: string;
  brand: string;
  existing: ReelManifest | null;
  base: ReelManifest | null;
  ready: ReelCut[];
  deleted: ReelCut[];
}): { manifest: ReelManifest; keptUnpushed: string[] } {
  const { existing, base } = input;
  const fileById = new Map((existing?.cuts ?? []).map((c) => [c.id, c]));
  const merge = (row: ReelCut): ReelCut => {
    const own = { ...(fileById.get(row.id) ?? {}) } as Record<string, unknown>;
    for (const f of SYNC_FIELDS) delete own[f];
    delete own.updatedAt;
    return { ...own, ...row } as ReelCut;
  };
  // The editor's order is kept; rows not in the file yet go after, in the order given.
  const order = new Map((existing?.cuts ?? []).map((c, i) => [c.id, i]));
  const ready = [...input.ready].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  const rowIds = new Set([...input.ready, ...input.deleted].map((c) => c.id));
  const baseIds = new Set((base?.cuts ?? []).map((c) => c.id));
  const unpushed = (existing?.cuts ?? []).filter((c) => !rowIds.has(c.id) && !baseIds.has(c.id));
  const { cuts: _c, deleted: _d, job: _j, brand: _b, ...extra } = (existing ?? {}) as ReelManifest & Record<string, unknown>;
  const manifest: ReelManifest = { ...extra, job: input.job, brand: input.brand, cuts: [...ready.map(merge), ...unpushed] };
  // Deleted rows, plus the file's own deleted entries that never had a row (kept so a delete can still be undone by hand).
  const deleted = [...input.deleted.map(merge), ...(existing?.deleted ?? []).filter((c) => !rowIds.has(c.id))];
  if (deleted.length) manifest.deleted = deleted;
  return { manifest, keptUnpushed: unpushed.map((c) => c.id) };
}
