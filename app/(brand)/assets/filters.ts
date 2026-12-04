/**
 * The library's view state, kept in the URL query string so a view can be reloaded or shared.
 * Defaults are left out of the URL. The same state turns into the parameters of GET /api/assets.
 */
import { assetKindValues, type AssetKind } from "@/lib/db/enums";

export const SORTS = ["newest", "oldest", "event", "captured"] as const;
export type AssetSort = (typeof SORTS)[number];

export const EVENT_TYPE_VALUES = ["wedding", "corporate", "brand_activation", "festival", "conference", "private_party", "wholesale", "other"] as const;
export const ORIENTATION_VALUES = ["vertical", "horizontal", "square"] as const;
export const SOURCE_VALUES = ["iphone", "pro_camera", "unknown"] as const;
export const SECTION_VALUES = ["events", "finished_edits", "brand_kit"] as const;
export const RIGHTS_VALUES = ["public", "needs_client_ok", "internal_only", "unset"] as const;

export interface AssetFilters {
  kind: AssetKind | null;
  tags: string[];
  /** Only these assets (the clips a finished video was made from). */
  assetIds: string[];
  eventIds: string[];
  /** People of the brand (Assets > People): every one chosen must be tagged in the asset. URL: person=<id>. */
  personIds: string[];
  months: string[];
  clients: string[];
  eventTypes: string[];
  orientations: string[];
  sources: string[];
  rights: string[];
  picked: boolean;
  /** Only finished videos. Off (the default): everything except them. URL: finished=1. */
  finished: boolean;
  /** Only posted assets (synced from published Instagram posts). With finished: either. URL: posted=1. */
  posted: boolean;
  /** Only the assets whose AI tagging failed (they are hidden from the library otherwise). */
  needsTagging: boolean;
  /** YYYY-MM-DD */
  capturedFrom: string;
  capturedTo: string;
  search: string;
  sort: AssetSort;
}

export const DEFAULT_FILTERS: AssetFilters = {
  kind: null,
  tags: [],
  assetIds: [],
  eventIds: [],
  personIds: [],
  months: [],
  clients: [],
  eventTypes: [],
  orientations: [],
  sources: [],
  rights: [],
  picked: false,
  finished: false,
  posted: false,
  needsTagging: false,
  capturedFrom: "",
  capturedTo: "",
  search: "",
  sort: "newest",
};

export const PAGE_SIZE = 120;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unique = (xs: string[]): string[] => Array.from(new Set(xs.map((x) => x.trim()).filter(Boolean)));
const only = (xs: string[], allowed: readonly string[]): string[] => unique(xs).filter((x) => allowed.includes(x));

/** List filters that map one-to-one to a repeated query parameter. */
const LISTS = [
  ["clients", "client", null],
  ["eventTypes", "eventType", EVENT_TYPE_VALUES],
  ["orientations", "orientation", ORIENTATION_VALUES],
  ["sources", "source", SOURCE_VALUES],
  ["rights", "rights", RIGHTS_VALUES],
] as const;

export function parseFilters(params: URLSearchParams): AssetFilters {
  const kind = params.get("kind");
  const sort = params.get("sort");
  const f: AssetFilters = {
    ...DEFAULT_FILTERS,
    kind: (assetKindValues as readonly string[]).includes(kind ?? "") ? (kind as AssetKind) : null,
    tags: unique(params.getAll("tag")).slice(0, 20),
    assetIds: unique(params.getAll("assetId")).filter((e) => UUID.test(e)).slice(0, 50),
    eventIds: unique(params.getAll("eventId")).filter((e) => UUID.test(e)).slice(0, 20),
    personIds: unique(params.getAll("person")).filter((e) => UUID.test(e)).slice(0, 10),
    months: unique(params.getAll("month")).filter((m) => MONTH.test(m)),
    picked: params.get("picked") === "true",
    finished: params.get("finished") === "1" || params.get("finished") === "true",
    posted: params.get("posted") === "1" || params.get("posted") === "true",
    needsTagging: params.get("needsTagging") === "1" || params.get("needsTagging") === "true",
    capturedFrom: DAY.test(params.get("capturedFrom") ?? "") ? (params.get("capturedFrom") as string) : "",
    capturedTo: DAY.test(params.get("capturedTo") ?? "") ? (params.get("capturedTo") as string) : "",
    search: (params.get("search") ?? "").trim().slice(0, 200),
    sort: (SORTS as readonly string[]).includes(sort ?? "") ? (sort as AssetSort) : "newest",
  };
  for (const [field, param, allowed] of LISTS) {
    f[field] = allowed ? only(params.getAll(param), allowed) : unique(params.getAll(param)).slice(0, 20);
  }
  return f;
}

/** Filters as they go in the page URL (no brand, no paging; defaults omitted). */
export function toUrlParams(f: AssetFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.kind) p.set("kind", f.kind);
  if (f.picked) p.set("picked", "true");
  if (f.needsTagging) p.set("needsTagging", "1");
  if (f.finished) p.set("finished", "1");
  if (f.posted) p.set("posted", "1");
  f.tags.forEach((v) => p.append("tag", v));
  f.assetIds.forEach((v) => p.append("assetId", v));
  f.eventIds.forEach((v) => p.append("eventId", v));
  f.personIds.forEach((v) => p.append("person", v));
  f.months.forEach((v) => p.append("month", v));
  for (const [field, param] of LISTS) f[field].forEach((v) => p.append(param, v));
  if (f.capturedFrom) p.set("capturedFrom", f.capturedFrom);
  if (f.capturedTo) p.set("capturedTo", f.capturedTo);
  if (f.search) p.set("search", f.search);
  if (f.sort !== "newest") p.set("sort", f.sort);
  return p;
}

/** Filters as GET /api/assets reads them. `facets` asks for the sidebar counts. */
export function toApiParams(brandId: string, f: AssetFilters, page: { limit: number; offset: number; facets?: boolean }): URLSearchParams {
  const p = toUrlParams(f);
  p.set("brandId", brandId);
  p.set("limit", String(page.limit));
  p.set("offset", String(page.offset));
  if (page.facets) p.set("facets", "true");
  return p;
}

/** Add the value to a list, or remove it when already there. */
export function toggle<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** How many filters (not counting the sort) narrow the view. */
export function activeFilterCount(f: AssetFilters): number {
  return (
    (f.kind ? 1 : 0) + (f.picked ? 1 : 0) + (f.needsTagging ? 1 : 0) + (f.finished ? 1 : 0) + (f.posted ? 1 : 0) + (f.search ? 1 : 0) + (f.capturedFrom ? 1 : 0) + (f.capturedTo ? 1 : 0) +
    f.tags.length + f.assetIds.length + f.eventIds.length + f.personIds.length + f.months.length +
    LISTS.reduce((n, [field]) => n + f[field].length, 0)
  );
}

export const EVENT_TYPE_LABEL: Record<string, string> = {
  wedding: "Wedding",
  corporate: "Corporate",
  brand_activation: "Brand activation",
  festival: "Festival",
  conference: "Conference",
  private_party: "Private party",
  wholesale: "Wholesale",
  other: "Other",
};
export const ORIENTATION_LABEL: Record<string, string> = { vertical: "Vertical", horizontal: "Horizontal", square: "Square" };
export const SOURCE_LABEL: Record<string, string> = { iphone: "iPhone", pro_camera: "Pro camera", unknown: "Not set" };
export const SECTION_LABEL: Record<string, string> = { finished_edits: "Finished", brand_kit: "Brand kit" };
export const RIGHTS_LABEL: Record<string, string> = { public: "Public", needs_client_ok: "Needs client OK", internal_only: "Internal only", unset: "Not set" };

/** A label for a vocabulary value, falling back to the value with underscores as spaces. */
export function labelOf(map: Record<string, string>, value: string | null | undefined): string {
  if (!value) return "";
  return map[value] ?? value.replace(/_/g, " ");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2025-11" becomes "Nov 2025"; anything else (null, odd text) becomes "No date". */
export function monthLabel(month: string | null | undefined): string {
  if (!month || !MONTH.test(month)) return "No date";
  return `${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;
}
