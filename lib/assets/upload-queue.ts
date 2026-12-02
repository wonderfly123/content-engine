/** The upload queue's pure parts (no React, no server): what to start next, the summary line, the progress. */

/**
 * staged = chosen but waiting for the person to press Upload (the batch form comes first); checking = being fingerprinted
 * and looked up (small files, before anything is uploaded); held = the library already has this file (or the person deleted
 * it before) and the person has not chosen yet; queued = ready to start; skipped = the person chose not to upload it.
 */
export type QueueStatus = "staged" | "checking" | "held" | "queued" | "uploading" | "done" | "skipped" | "error";

/** Why a file is held: the same bytes are in the library, or the person deleted this file before. */
export type DuplicateNotice = { kind: "in_library"; assetId: string; title: string } | { kind: "deleted_before" };

/** Files up to this size are fingerprinted BEFORE uploading, so a duplicate is flagged first; bigger ones are fingerprinted while their parts go up. */
export const HASH_FIRST_MAX_BYTES = 200 * 1024 * 1024;

export interface QueueEntry {
  id: string;
  status: QueueStatus;
  size: number;
  uploaded: number;
  /** "pending" while the AI tags it, "done" when it has, "failed" when it could not, "none" for files that are not tagged, "slow" when it was still pending after the panel gave up watching. */
  tagging?: "pending" | "done" | "failed" | "none" | "slow";
  /** MD5 of the file's bytes (lib/assets/md5.ts), once known. */
  md5?: string | null;
  notice?: DuplicateNotice;
}

/** Files uploaded at once: big videos use the line well on their own (4 parts each). */
export const PARALLEL_FILES = 2;

/** The ids to start now, in order, so that at most `PARALLEL_FILES` are uploading. */
export function toStart(queue: readonly QueueEntry[], parallel = PARALLEL_FILES): string[] {
  const running = queue.filter((q) => q.status === "uploading").length;
  return queue.filter((q) => q.status === "queued").slice(0, Math.max(0, parallel - running)).map((q) => q.id);
}

/** What the library lookup (POST /api/assets/uploads/check) answered. */
export interface HashLookup {
  found: Array<{ md5: string; assetId: string; title: string }>;
  deleted: string[];
}

/** Upload pressed: files small enough to fingerprint first go to "checking", the rest straight to "queued". */
export function release<T extends QueueEntry>(queue: readonly T[], patch: Partial<T> = {}): T[] {
  return queue.map((q) => (q.status === "staged" ? { ...q, ...patch, status: q.size <= HASH_FIRST_MAX_BYTES ? ("checking" as const) : ("queued" as const) } : q));
}

/**
 * The fingerprints are in (`hashed`: id -> md5, null when the browser could not read the file) and so is the lookup (null
 * when the lookup failed: nothing is held, everything uploads). A file the library has, or that was deleted before, is held
 * for the person's choice; every other file is queued. Only entries that are "checking" change.
 */
export function applyLookup<T extends QueueEntry>(queue: readonly T[], hashed: Readonly<Record<string, string | null>>, lookup: HashLookup | null): T[] {
  const found = new Map((lookup?.found ?? []).map((f) => [f.md5, f]));
  const deleted = new Set(lookup?.deleted ?? []);
  return queue.map((q) => {
    if (q.status !== "checking") return q;
    const md5 = hashed[q.id] ?? null;
    const hit = md5 ? found.get(md5) : undefined;
    if (hit) return { ...q, md5, status: "held" as const, notice: { kind: "in_library" as const, assetId: hit.assetId, title: hit.title } };
    if (md5 && deleted.has(md5)) return { ...q, md5, status: "held" as const, notice: { kind: "deleted_before" as const } };
    return { ...q, md5, status: "queued" as const };
  });
}

/** The person's choice for held files (`ids` = those given, or every held file): Skip leaves them out, Upload anyway queues them. */
export function resolveHeld<T extends QueueEntry>(queue: readonly T[], choice: "skip" | "upload", ids?: readonly string[]): T[] {
  const only = ids ? new Set(ids) : null;
  return queue.map((q) => {
    if (q.status !== "held" || (only && !only.has(q.id))) return q;
    return { ...q, status: choice === "skip" ? ("skipped" as const) : ("queued" as const) };
  });
}

/** The one line over a batch with held files ("3 already in the library"), or null when nothing is held. */
export function heldLine(queue: readonly QueueEntry[]): string | null {
  const held = queue.filter((q) => q.status === "held");
  const inLibrary = held.filter((q) => q.notice?.kind === "in_library").length;
  const before = held.length - inLibrary;
  const parts = [...(inLibrary ? [`${inLibrary} already in the library`] : []), ...(before ? [`${before} you deleted before`] : [])];
  return parts.length ? parts.join(" · ") : null;
}

export interface QueueSummary {
  total: number;
  done: number;
  failed: number;
  skipped: number;
  waiting: number;
  uploading: number;
  /** Bytes sent of the bytes to send, across the files not yet failed. */
  percent: number;
  finished: boolean;
  line: string;
}

export function summarise(queue: readonly QueueEntry[]): QueueSummary {
  const done = queue.filter((q) => q.status === "done").length;
  const failed = queue.filter((q) => q.status === "error").length;
  const uploading = queue.filter((q) => q.status === "uploading").length;
  const skipped = queue.filter((q) => q.status === "skipped").length;
  const waiting = queue.filter((q) => q.status === "queued" || q.status === "staged" || q.status === "checking" || q.status === "held").length;
  const live = queue.filter((q) => q.status !== "error" && q.status !== "skipped");
  const bytes = live.reduce((n, q) => n + q.size, 0);
  const sent = live.reduce((n, q) => n + (q.status === "done" ? q.size : Math.min(q.uploaded, q.size)), 0);
  const finished = queue.length > 0 && uploading === 0 && waiting === 0;
  const parts = [`${done} of ${queue.length - skipped} added`];
  if (skipped) parts.push(`${skipped} skipped`);
  if (failed) parts.push(`${failed} failed`);
  const tagging = queue.filter((q) => q.status === "done" && q.tagging === "pending").length;
  if (tagging) parts.push(`${tagging} being tagged`);
  return { total: queue.length, done, failed, skipped, waiting, uploading, percent: bytes > 0 ? Math.round((sent / bytes) * 100) : 0, finished, line: parts.join(" · ") };
}

/** Per-file percent, 0 to 100. */
export const filePercent = (q: Pick<QueueEntry, "size" | "uploaded" | "status">): number => (q.status === "done" ? 100 : q.size > 0 ? Math.min(100, Math.round((q.uploaded / q.size) * 100)) : 0);
