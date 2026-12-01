/** Pure logic of the library's multi-select: ranges, bulk changes, and a small worker pool. */

/** How many requests a bulk edit has in flight at once. */
export const BULK_CONCURRENCY = 4;

/** Ids from `from` to `to` inclusive, in list order; just `to` when `from` is not in the list. */
export function rangeIds(ordered: readonly string[], from: string | null, to: string): string[] {
  const a = from ? ordered.indexOf(from) : -1;
  const b = ordered.indexOf(to);
  if (b < 0) return [];
  if (a < 0) return [to];
  return ordered.slice(Math.min(a, b), Math.max(a, b) + 1);
}

export function toggleId(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (!next.has(id)) next.add(id);
  else next.delete(id);
  return next;
}

export function addIds(selected: ReadonlySet<string>, ids: readonly string[]): Set<string> {
  return new Set([...selected, ...ids]);
}

/** What the person touched in the bulk edit form; an untouched field is "" / empty and is never sent. Tags are picked from the brand's list. */
export interface BulkForm {
  eventName: string;
  addTags: string[];
  removeTags: string[];
  /** "" = leave as is; else iphone, pro_camera or unknown (Not set). */
  source: string;
  /** "" = leave as is; finished_edits = Finished video: Yes; events = No. The server skips posted assets, logos and graphics. */
  section: string;
}

export const EMPTY_BULK: BulkForm = { eventName: "", addTags: [], removeTags: [], source: "", section: "" };

export const bulkTouched = (f: BulkForm): boolean =>
  f.eventName.trim() !== "" || f.addTags.length > 0 || f.removeTags.length > 0 || f.source !== "" || f.section !== "";

/** The PATCH body for one asset: only the touched fields; tags are worked out from the asset's own tags. */
export function bulkPatch(form: BulkForm, currentTags: readonly string[]): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (form.eventName.trim()) body.eventName = form.eventName.trim();
  if (form.source) body.captureSource = form.source;
  if (form.section) body.section = form.section;
  const add = form.addTags;
  const remove = new Set(form.removeTags);
  if (add.length > 0 || remove.size > 0) {
    const next = Array.from(new Set([...currentTags, ...add])).filter((t) => !remove.has(t));
    if (next.join("\n") !== currentTags.join("\n")) body.tags = next.slice(0, 32);
  }
  return body;
}

export interface WorkResult<T> {
  item: T;
  ok: boolean;
}

/** Runs `work` over `items` with at most `limit` in flight; a thrown error or false result is a failure. Order of results = order of items. */
export async function runLimited<T>(items: readonly T[], limit: number, work: (item: T) => Promise<boolean>, onProgress?: (done: number) => void): Promise<Array<WorkResult<T>>> {
  const results: Array<WorkResult<T>> = new Array(items.length);
  let next = 0;
  let done = 0;
  async function lane() {
    while (next < items.length) {
      const i = next++;
      let ok = false;
      try {
        ok = await work(items[i]);
      } catch {
        ok = false;
      }
      results[i] = { item: items[i], ok };
      onProgress?.(++done);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}
