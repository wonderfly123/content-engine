/**
 * Previous/next on the detail page. The grid remembers the ids it has loaded, in order, and the page query that
 * produced them, in sessionStorage; the detail page reads them back. A deep link has no list and shows only "Back".
 */
const KEY = "assetLibraryNav";

export interface AssetNav {
  ids: string[];
  /** The library page's query string (filters), so "Back" returns to the same view. */
  query: string;
  /** More assets exist beyond the loaded ids. */
  hasMore: boolean;
}

export function saveAssetNav(nav: AssetNav): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(nav));
  } catch {
    // Private mode or full storage: previous/next is simply unavailable.
  }
}

export function readAssetNav(): AssetNav | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object") return null;
    const { ids, query, hasMore } = v as Partial<AssetNav>;
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) return null;
    return { ids, query: typeof query === "string" ? query : "", hasMore: Boolean(hasMore) };
  } catch {
    return null;
  }
}

/** The neighbours of `id` in the remembered list; null at either end or when the id is not in it. */
export function neighbours(nav: AssetNav | null, id: string): { prev: string | null; next: string | null; index: number; total: number } | null {
  if (!nav) return null;
  const index = nav.ids.indexOf(id);
  if (index < 0) return null;
  return { prev: nav.ids[index - 1] ?? null, next: nav.ids[index + 1] ?? null, index, total: nav.ids.length };
}
