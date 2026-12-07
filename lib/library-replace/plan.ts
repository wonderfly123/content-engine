/**
 * Which library originals to replace with their prepared copy, and every reason one is not. Pure: the folder's facts
 * (./scan.ts) and, with --check-db or --execute, the asset rows (./db.ts) go in; a plan comes out. The same checks run
 * again per asset right before --execute changes anything (./execute.ts).
 *
 * Timeline rule: a copy keeps the original's length and frame rate, so cuts, clip lists, caption times and people's
 * on-screen times that point at the asset stay valid. A copy whose length differs from the original's by more than one
 * frame (plus DURATION_PAD_SEC for the container's audio padding, the batch's own tolerance), or whose frame rate
 * differs, is refused.
 */
import type { Sidecar } from "./sidecar";

/** Container and audio padding (AAC priming is ~21 ms): the same slack the batch's own duration check allows. */
export const DURATION_PAD_SEC = 0.02;
/** The asset row keeps whole seconds (rounded), so it is compared with half a second of slack plus one frame. */
const ROW_ROUNDING_SEC = 0.5;

export type SkipReason =
  | "bad_sidecar"
  | "id_mismatch"
  | "kept_as_is"
  | "copy_failed"
  | "partial_copy"
  | "unknown_decision"
  | "copy_missing"
  | "copy_not_the_checked_one"
  | "checks_failed"
  | "no_checks"
  | "unreadable_copy"
  | "duration_mismatch"
  | "fps_mismatch"
  | "not_smaller"
  | "not_found"
  | "not_video"
  | "archived"
  | "chat_clip"
  | "not_on_r2"
  | "changed_since_copy"
  | "asset_duration_mismatch"
  | "replaced_elsewhere";

export const SKIP_TEXT: Record<SkipReason, string> = {
  bad_sidecar: "the sidecar could not be read",
  id_mismatch: "the sidecar names another asset than its file name",
  kept_as_is: "kept as is (no copy made)",
  copy_failed: "the copy failed in the batch",
  partial_copy: "only part of the clip was copied (a test encode)",
  unknown_decision: "the sidecar's decision is not one this tool knows",
  copy_missing: "the sidecar says a copy was made but the .mp4 is missing",
  copy_not_the_checked_one: "the .mp4's size differs from the one the batch checked",
  checks_failed: "the batch's checks did not all pass",
  no_checks: "the sidecar has no checks",
  unreadable_copy: "ffprobe could not read the copy",
  duration_mismatch: "the copy's length differs from the original's by more than one frame",
  fps_mismatch: "the copy's frame rate differs from the original's",
  not_smaller: "the copy is not smaller than the original",
  not_found: "no such asset in this brand",
  not_video: "the asset is not a video",
  archived: "the asset is archived",
  chat_clip: "the asset is a chat upload (its storage is counted through the clip; not replaced here)",
  not_on_r2: "the asset's file is not on this workspace's R2 storage",
  changed_since_copy: "the asset's file changed since the copy was made",
  asset_duration_mismatch: "the copy's length does not match the asset's recorded length",
  replaced_elsewhere: "the asset has an active replacement but points at another file",
};

/** What ffprobe says about the copy. */
export interface CopyProbe {
  durationSec: number;
  fps: number | null;
  width: number | null;
  height: number | null;
}

/** One asset's files in the folder. */
export interface CopyEntry {
  /** From the file name (a UUID, lowercase). */
  id: string;
  sidecar: Sidecar | null;
  sidecarError: string | null;
  copyPath: string | null;
  copyBytes: number | null;
  probe: CopyProbe | null;
  probeError: string | null;
}

/** The asset row as the checks need it (./db.ts). */
export interface AssetFacts {
  id: string;
  kind: string;
  archived: boolean;
  storageUrl: string;
  sizeBytes: number | null;
  contentMd5: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  mimeType: string | null;
  mediaObjectId: string | null;
}

/** The asset's active swap (asset_replaced_files, undone_at null). */
export interface ActiveSwap {
  id: string;
  oldKey: string;
  oldSizeBytes: number;
  newKey: string;
  newMd5: string;
  newSizeBytes: number;
  oldRemovedAt: Date | null;
  replacedAt: Date;
  webCopyResetAt: Date | null;
  picturesStatus: string;
}

export interface DbFacts {
  asset: AssetFacts | null;
  active: ActiveSwap | null;
}

export type ItemStatus = "replace" | "skip" | "already_replaced";

export interface PlanItem {
  id: string;
  status: ItemStatus;
  reasons: SkipReason[];
  /** Notes that do not stop the swap. */
  flags: string[];
  currentBytes: number | null;
  newBytes: number | null;
  savingBytes: number | null;
  fromSize: string | null;
  toSize: string | null;
  oldKey: string | null;
}

const R2 = "r2://";

/** The asset's R2 key when it sits under this workspace (no path tricks); else null. */
export function workspaceKeyOf(storageUrl: string, workspaceId: string): string | null {
  if (!storageUrl.startsWith(R2)) return null;
  const key = storageUrl.slice(R2.length);
  // eslint-disable-next-line no-control-regex
  if (!key.startsWith(`ws/${workspaceId.toLowerCase()}/`) || /[\\\u0000-\u001f\u007f]/.test(key) || key.split("/").some((p) => p === "" || p === "." || p === "..")) return null;
  return key;
}

const size = (w: number | null | undefined, h: number | null | undefined): string | null => (w && h ? `${w}x${h}` : null);

/** One frame of the original (falls back to the copy's rate, then 30 fps). */
export const frameSec = (sidecar: Sidecar | null, probe: CopyProbe | null): number => 1 / (sidecar?.source.fps || probe?.fps || 30);

/** The checks that need only the folder: sidecar, decision, copy file, probe, length, frame rate, smaller. */
export function fileReasons(e: CopyEntry): SkipReason[] {
  const out: SkipReason[] = [];
  const s = e.sidecar;
  if (!s) return ["bad_sidecar"];
  if (s.assetId && s.assetId !== e.id) out.push("id_mismatch");
  if (s.decision === "keep") return [...out, "kept_as_is"];
  if (s.decision === "failed") return [...out, "copy_failed"];
  if (s.decision === "partial") out.push("partial_copy");
  if (s.decision === "unknown") out.push("unknown_decision");
  if (!e.copyPath || e.copyBytes === null) return [...out, "copy_missing"];
  if (s.outputBytes !== null && s.outputBytes !== e.copyBytes) out.push("copy_not_the_checked_one");
  if (s.checksOk === null) out.push("no_checks");
  else if (!s.checksOk) out.push("checks_failed");
  if (!e.probe) out.push("unreadable_copy");
  else {
    const frame = frameSec(s, e.probe);
    if (s.source.durationSec === null || Math.abs(e.probe.durationSec - s.source.durationSec) > frame + DURATION_PAD_SEC) out.push("duration_mismatch");
    if (!s.source.fps || !e.probe.fps || Math.abs(e.probe.fps - s.source.fps) > 0.005 * s.source.fps) out.push("fps_mismatch");
  }
  if (e.copyBytes >= s.source.sizeBytes) out.push("not_smaller");
  return out;
}

/** The checks against the asset row (only with the database). */
export function rowReasons(e: CopyEntry, db: DbFacts, workspaceId: string): SkipReason[] {
  const a = db.asset;
  if (!a) return ["not_found"];
  const out: SkipReason[] = [];
  if (a.kind !== "video") out.push("not_video");
  if (a.archived) out.push("archived");
  if (a.mediaObjectId) out.push("chat_clip");
  const key = workspaceKeyOf(a.storageUrl, workspaceId);
  if (!key) out.push("not_on_r2");
  if (db.active) out.push("replaced_elsewhere"); // an active swap whose new file is not the current one (the current one is handled as already_replaced)
  const s = e.sidecar;
  if (s) {
    const changed =
      (s.source.key !== null && s.source.key !== key) ||
      (a.sizeBytes !== null && a.sizeBytes !== s.source.sizeBytes) ||
      (s.source.md5 !== null && a.contentMd5 !== null && s.source.md5 !== a.contentMd5);
    if (changed) out.push("changed_since_copy");
    if (a.sizeBytes !== null && e.copyBytes !== null && e.copyBytes >= a.sizeBytes && !out.includes("not_smaller")) out.push("not_smaller");
  }
  if (e.probe && a.durationSec !== null && Math.abs(e.probe.durationSec - a.durationSec) > ROW_ROUNDING_SEC + frameSec(s, e.probe)) out.push("asset_duration_mismatch");
  return out;
}

/** The plan for one asset. `db` is undefined when the database was not read (a dry run without --check-db). */
export function planItem(e: CopyEntry, workspaceId: string, db?: DbFacts): PlanItem {
  const s = e.sidecar;
  const a = db?.asset ?? null;
  const base: PlanItem = {
    id: e.id,
    status: "skip",
    reasons: [],
    flags: [],
    currentBytes: a?.sizeBytes ?? s?.source.sizeBytes ?? null,
    newBytes: e.copyBytes,
    savingBytes: null,
    fromSize: size(a?.width ?? s?.source.width, a?.height ?? s?.source.height),
    toSize: size(e.probe?.width, e.probe?.height),
    oldKey: a ? workspaceKeyOf(a.storageUrl, workspaceId) : s?.source.key ?? null,
  };
  // Swapped on an earlier run and still pointing at its copy: nothing to swap, only follow-ups to finish.
  if (a && db?.active && a.storageUrl === `${R2}${db.active.newKey}`) {
    return { ...base, status: "already_replaced", currentBytes: db.active.oldSizeBytes, newBytes: db.active.newSizeBytes, savingBytes: db.active.oldSizeBytes - db.active.newSizeBytes, oldKey: db.active.oldKey };
  }
  const reasons = [...fileReasons(e), ...(db ? rowReasons(e, db, workspaceId).filter((r) => !fileReasons(e).includes(r)) : [])];
  const flags: string[] = [];
  if (s && !s.assetId) flags.push("sidecar names no asset id (file name used)");
  if (!db) flags.push("asset row not checked (add --check-db)");
  if (a && a.sizeBytes === null) flags.push("size not on the row (over 2 GB): checked against R2 at --execute");
  if (a?.contentMd5 && s && !s.source.md5) flags.push("sidecar has no source MD5 (key and size compared)");
  if (base.fromSize && base.toSize && base.fromSize !== base.toSize) flags.push(`resolution ${base.fromSize} -> ${base.toSize}`);
  const saving = base.currentBytes !== null && base.newBytes !== null ? base.currentBytes - base.newBytes : null;
  return { ...base, status: reasons.length ? "skip" : "replace", reasons, flags, savingBytes: saving };
}

export interface Plan {
  items: PlanItem[];
  totals: { replace: number; alreadyReplaced: number; skipped: number; currentBytes: number; newBytes: number; savingBytes: number };
  skips: Partial<Record<SkipReason, number>>;
  overLimit: number;
}

/** Plans every entry; `--only` ids outside the folder are reported as copy_missing-free "not in folder" by the caller. `limit` caps the swaps (0 = no cap). */
export function buildPlan(entries: readonly CopyEntry[], workspaceId: string, dbFacts?: ReadonlyMap<string, DbFacts>, limit = 0): Plan {
  const items: PlanItem[] = [];
  let swaps = 0;
  let overLimit = 0;
  for (const e of [...entries].sort((x, y) => x.id.localeCompare(y.id))) {
    const db = dbFacts ? (dbFacts.get(e.id) ?? { asset: null, active: null }) : undefined;
    const item = planItem(e, workspaceId, db);
    if (item.status === "replace" && limit > 0 && swaps >= limit) {
      overLimit++;
      continue;
    }
    if (item.status === "replace") swaps++;
    items.push(item);
  }
  const totals = { replace: 0, alreadyReplaced: 0, skipped: 0, currentBytes: 0, newBytes: 0, savingBytes: 0 };
  const skips: Partial<Record<SkipReason, number>> = {};
  for (const i of items) {
    if (i.status === "skip") {
      totals.skipped++;
      for (const r of i.reasons) skips[r] = (skips[r] ?? 0) + 1;
      continue;
    }
    if (i.status === "replace") totals.replace++;
    else totals.alreadyReplaced++;
    if (i.status === "replace") {
      totals.currentBytes += i.currentBytes ?? 0;
      totals.newBytes += i.newBytes ?? 0;
      totals.savingBytes += i.savingBytes ?? 0;
    }
  }
  return { items, totals, skips, overLimit };
}
