/**
 * What an import would do, decided before anything is uploaded: which files it takes, which it skips and why,
 * how big it is, which events it makes (after merging duplicate folders and deriving each one's month and date
 * from its footage's capture times) and what the AI should cost. Pure: the scan of the folder, the list of paths
 * already imported and the duplicate map are handed in.
 */
import type { CaptureSource, Section } from "@/lib/assets/vocab";
import { deriveEventDates, type EventDates } from "./dates";
import { ESTIMATED_EVENT_FACTS_USD, estimateTagUsd } from "./cost-guard";
import type { FileType } from "./paths";

export type PlannedKind = "image" | "video" | "logo" | "graphic";

export interface ScannedEvent {
  /** Canonical event name: "Bloomingdale's - Activation". */
  name: string;
  /** "YYYY-MM" from the canonical folder name. */
  folderMonth: string;
  canonicalFolder: string;
  /** The folder the file actually sits in is an alias merged into the canonical one. */
  fromAlias: boolean;
}

export interface ScannedFile {
  /** `/`-separated, relative to the import folder. */
  rel: string;
  bytes: number;
  type: FileType;
  /** The asset kind the folder rules give it. */
  kind: PlannedKind;
  event: ScannedEvent | null;
  section: Section;
  captureSource: CaptureSource;
  /** What a container folder on the file's path says (iPhone Camera Roll = iphone); used when the file has no camera make. */
  containerSource: CaptureSource | null;
  /** ISO string with the capture time's wall-clock digits (manifest, else EXIF), or null. */
  capturedAt: string | null;
}

export type SkipReason = "already_imported" | "not_selected" | "no_event" | "over_limit" | "duplicate" | "deleted_in_app" | "in_library";
export interface Skipped {
  rel: string;
  reason: SkipReason;
  detail?: string;
}

export interface PlanOptions {
  /** Only top-level folders whose name starts with this ("2026-"). Empty takes every event folder. */
  onlyPrefix: string;
  /** At most this many new files (after skips); 0 or undefined = no limit. */
  limit?: number;
}

export const eventKey = (name: string): string => name.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

export interface EventSummary extends EventDates {
  key: string;
  name: string;
  files: number;
  bytes: number;
  /** Capture times known for the event's footage. */
  captured: number;
}

export interface ImportPlan {
  items: ScannedFile[];
  skipped: Skipped[];
  totals: { files: number; bytes: number; images: number; videos: number; logos: number; graphics: number; estimatedTagUsd: number };
  /** The events of the files that will be imported, with month and date derived from ALL of each event's footage. */
  byEvent: EventSummary[];
  sections: Record<string, number>;
  sources: Record<string, number>;
}

/** The first folder of a relative path, or null for a file directly in the import folder. */
export const topFolder = (rel: string): string | null => (rel.includes("/") ? rel.slice(0, rel.indexOf("/")) : null);

/** Files the owner deleted in the app (their source_path is on the brand's importSkipPaths; their contents are on importSkipHashes, see Fingerprints), and the byte-identical groups they belong to. */
export interface DeletedInfo {
  paths: ReadonlySet<string>;
  /** The keeper path of each identical group that has a deleted file in it. */
  groups: ReadonlySet<string>;
}
const NONE_DELETED: DeletedInfo = { paths: new Set(), groups: new Set() };

/**
 * A file is "deleted" when its own path is listed, or when it is byte-identical to a file that is (same picture, so the
 * twin must not come back in its place). `duplicates` maps each non-keeper to its keeper; the keeper names the group.
 */
export function deletedInfo(files: readonly ScannedFile[], listed: ReadonlySet<string>, duplicates: ReadonlyMap<string, string>): DeletedInfo {
  if (listed.size === 0) return NONE_DELETED;
  const groups = new Set<string>();
  for (const f of files) if (listed.has(f.rel)) groups.add(duplicates.get(f.rel) ?? f.rel);
  return { paths: listed, groups };
}

/**
 * What the files' contents say (MD5, lib/assets/md5.ts): the fingerprint of each file that was hashed, the fingerprints of the
 * brand's non-archived assets, and the fingerprints of files deleted in the app. Only files not already matched by path are
 * hashed, so a file with no entry in `byRel` is simply not judged by content.
 */
export interface Fingerprints {
  byRel: ReadonlyMap<string, string>;
  inLibrary: ReadonlySet<string>;
  deleted: ReadonlySet<string>;
}
export const NO_FINGERPRINTS: Fingerprints = { byRel: new Map(), inLibrary: new Set(), deleted: new Set() };

/** The files that still need a fingerprint: those the plan would import if only paths (and same-event twins) were known. */
export function needsFingerprint(files: readonly ScannedFile[], opts: PlanOptions, imported: ReadonlySet<string>, duplicates: ReadonlyMap<string, string>, deleted: DeletedInfo = NONE_DELETED): ScannedFile[] {
  return files.filter((f) => decide(f, opts, imported, duplicates, deleted) === null);
}

/** Why one file is left out of the plan, or null when it goes in. */
export function decide(file: ScannedFile, opts: PlanOptions, imported: ReadonlySet<string>, duplicates: ReadonlyMap<string, string>, deleted: DeletedInfo = NONE_DELETED, prints: Fingerprints = NO_FINGERPRINTS): Skipped | null {
  const top = topFolder(file.rel);
  if (!top || !file.event) return { rel: file.rel, reason: "no_event", detail: top ?? "(root)" };
  if (opts.onlyPrefix && !top.startsWith(opts.onlyPrefix)) return { rel: file.rel, reason: "not_selected" };
  // A file that is in the library now is never "deleted" (it was brought back).
  if (!imported.has(file.rel) && (deleted.paths.has(file.rel) || deleted.groups.has(duplicates.get(file.rel) ?? file.rel))) return { rel: file.rel, reason: "deleted_in_app" };
  const keeper = duplicates.get(file.rel);
  if (keeper) return { rel: file.rel, reason: "duplicate", detail: keeper };
  if (imported.has(file.rel)) return { rel: file.rel, reason: "already_imported" };
  // The same bytes under another path: already in the library, or deleted in the app before.
  const md5 = prints.byRel.get(file.rel);
  if (md5 && prints.inLibrary.has(md5)) return { rel: file.rel, reason: "in_library" };
  if (md5 && prints.deleted.has(md5)) return { rel: file.rel, reason: "deleted_in_app", detail: "same contents as a file deleted earlier" };
  return null;
}

/** Month and date per event, from every scanned file of the event (imported or not). */
export function deriveAllEvents(files: readonly ScannedFile[]): Map<string, { name: string; dates: EventDates; captured: number }> {
  const groups = new Map<string, { name: string; folderMonth: string; times: string[] }>();
  for (const f of files) {
    if (!f.event) continue;
    const k = eventKey(f.event.name);
    const g = groups.get(k) ?? { name: f.event.name, folderMonth: f.event.folderMonth, times: [] };
    if (f.capturedAt) g.times.push(f.capturedAt);
    groups.set(k, g);
  }
  return new Map([...groups].map(([k, g]) => [k, { name: g.name, dates: deriveEventDates(g.times, g.folderMonth), captured: g.times.length }]));
}

export function buildPlan(files: readonly ScannedFile[], opts: PlanOptions, imported: ReadonlySet<string> = new Set(), duplicates: ReadonlyMap<string, string> = new Map(), deleted: DeletedInfo = NONE_DELETED, prints: Fingerprints = NO_FINGERPRINTS): ImportPlan {
  const items: ScannedFile[] = [];
  const skipped: Skipped[] = [];
  // A stable order, so a --limit run and the next run see the same sequence.
  const ordered = [...files].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  for (const f of ordered) {
    const why = decide(f, opts, imported, duplicates, deleted, prints);
    if (why) skipped.push(why);
    else if (opts.limit && opts.limit > 0 && items.length >= opts.limit) skipped.push({ rel: f.rel, reason: "over_limit" });
    else items.push(f);
  }
  const derived = deriveAllEvents(ordered.filter((f) => !decide(f, opts, new Set(), new Map())));
  const events = new Map<string, EventSummary>();
  const sections: Record<string, number> = {};
  const sources: Record<string, number> = {};
  const totals = { files: items.length, bytes: 0, images: 0, videos: 0, logos: 0, graphics: 0, estimatedTagUsd: 0 };
  for (const f of items) {
    totals.bytes += f.bytes;
    if (f.kind === "video") totals.videos++;
    else if (f.kind === "logo") totals.logos++;
    else if (f.kind === "graphic") totals.graphics++;
    else totals.images++;
    totals.estimatedTagUsd += estimateTagUsd(f.kind);
    sections[f.section] = (sections[f.section] ?? 0) + 1;
    sources[f.captureSource] = (sources[f.captureSource] ?? 0) + 1;
    const key = eventKey(f.event!.name);
    const d = derived.get(key)!;
    const e = events.get(key) ?? { key, name: d.name, ...d.dates, files: 0, bytes: 0, captured: d.captured };
    e.files++;
    e.bytes += f.bytes;
    events.set(key, e);
  }
  // Each event that is new costs one small AI call for its client and type (an upper bound: known events cost nothing).
  totals.estimatedTagUsd = Math.round((totals.estimatedTagUsd + events.size * ESTIMATED_EVENT_FACTS_USD) * 100) / 100;
  return {
    items,
    skipped,
    totals,
    byEvent: [...events.values()].sort((a, b) => (a.month === b.month ? a.name.localeCompare(b.name) : a.month < b.month ? -1 : 1)),
    sections,
    sources,
  };
}

/**
 * After a --include-deleted import: which entries to take off the brand's "deleted" lists. A path or fingerprint comes off only
 * when it was on the list before AND the file is in the library now (so a file that failed to import stays listed).
 */
export function broughtBack(items: readonly ScannedFile[], prints: Fingerprints, listed: { paths: ReadonlySet<string>; hashes: ReadonlySet<string> }, now: { paths: ReadonlySet<string>; hashes: ReadonlySet<string> }): { paths: string[]; hashes: string[] } {
  const paths = items.map((f) => f.rel).filter((p) => listed.paths.has(p) && now.paths.has(p));
  const hashes = items.map((f) => prints.byRel.get(f.rel)).filter((h): h is string => !!h && listed.hashes.has(h) && now.hashes.has(h));
  return { paths, hashes: [...new Set(hashes)] };
}

/** How many skipped files there are per reason. */
export function countSkips(skipped: readonly Skipped[]): Record<SkipReason, number> {
  const out: Record<SkipReason, number> = { already_imported: 0, not_selected: 0, no_event: 0, over_limit: 0, duplicate: 0, deleted_in_app: 0, in_library: 0 };
  for (const s of skipped) out[s.reason]++;
  return out;
}

/**
 * Files that are the same bytes as another file of the same event (after merging duplicate folders). Files are grouped
 * by event and size; only same-size groups are hashed. The keeper of a group is the file outside an alias folder, then
 * the first by path, so it is the same file on every run, whether or not it is imported yet. Returns duplicate -> keeper.
 */
export async function findDuplicates(files: readonly ScannedFile[], hash: (rel: string) => Promise<string>): Promise<Map<string, string>> {
  const bySize = new Map<string, ScannedFile[]>();
  for (const f of files) {
    if (!f.event || f.bytes === 0) continue;
    const k = `${eventKey(f.event.name)}\0${f.bytes}`;
    bySize.set(k, [...(bySize.get(k) ?? []), f]);
  }
  const out = new Map<string, string>();
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    const byHash = new Map<string, ScannedFile[]>();
    for (const f of group) {
      const h = await hash(f.rel);
      byHash.set(h, [...(byHash.get(h) ?? []), f]);
    }
    for (const same of byHash.values()) {
      if (same.length < 2) continue;
      same.sort((a, b) => Number(a.event!.fromAlias) - Number(b.event!.fromAlias) || (a.rel < b.rel ? -1 : 1));
      for (const dup of same.slice(1)) out.set(dup.rel, same[0].rel);
    }
  }
  return out;
}
