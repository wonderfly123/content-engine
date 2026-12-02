/**
 * Pure rules for the filter panel: which groups and options to show, and which groups are open.
 * `available` is what exists in the brand's whole library; `counts` is how many assets each option gives
 * with every other filter applied (the group's own filter left out).
 */
import type { FacetCount, FacetEvent } from "./use-asset-library";

export interface Option {
  value: string;
  count: number;
}

/**
 * A group's options: every value in the unfiltered library (vocabulary order first, then any others in the order given),
 * plus selected values that are not in it, so a selection can always be unticked. A value with no assets under the other filters counts 0.
 */
export function optionsFor(order: readonly string[], available: readonly FacetCount[] | undefined, counts: readonly FacetCount[] | undefined, selected: readonly string[]): Option[] {
  const now = new Map((counts ?? []).map((c) => [c.value, c.count]));
  const exists = (available ?? []).map((c) => c.value);
  const known = new Set(exists);
  const values = [...order.filter((v) => known.has(v)), ...exists.filter((v) => !order.includes(v)), ...selected.filter((v) => !known.has(v))];
  return values.map((value) => ({ value, count: now.get(value) ?? 0 }));
}

/** A group is shown when the unfiltered library offers a choice (2+ options) or something in it is selected. */
export const groupShown = (available: readonly unknown[] | undefined, selectedCount: number): boolean => selectedCount > 0 || (available?.length ?? 0) >= 2;

/** Open when the person opened or closed it, else open exactly while something in it is selected. */
export const isGroupOpen = (userState: boolean | undefined, selectedCount: number): boolean => userState ?? selectedCount > 0;

/** Groups that have a selection and no stored state become open, so they stay open after the selection is removed. Returns the same object when nothing changes. */
export function stickOpen(state: Record<string, boolean>, selectedBy: Record<string, number>): Record<string, boolean> {
  const add = Object.keys(selectedBy).filter((k) => selectedBy[k] > 0 && state[k] === undefined);
  return add.length === 0 ? state : { ...state, ...Object.fromEntries(add.map((k) => [k, true])) };
}

/** Events for the Event group: the unfiltered library's events with the current counts (0 when the other filters rule them out). */
export function eventOptions(available: readonly FacetEvent[] | undefined, current: readonly FacetEvent[] | undefined, selectedIds: readonly string[]): FacetEvent[] {
  const now = new Map((current ?? []).map((e) => [e.id, e.count]));
  const list = (available ?? []).map((e) => ({ ...e, count: now.get(e.id) ?? 0 }));
  const known = new Set(list.map((e) => e.id));
  const missing = (current ?? []).filter((e) => !known.has(e.id));
  return [...list, ...missing, ...selectedIds.filter((id) => !known.has(id) && !missing.some((m) => m.id === id)).map((id) => ({ id, name: "Event", month: null, client: null, eventType: null, usageRights: null, count: 0 }))];
}

/** Tag groups under their headings: unfiltered tags with current counts, in the vocabulary's order; selected tags outside them go first under "Selected". */
export function tagSectionsFor(
  available: { tagGroups?: Array<{ group: string; tags: FacetCount[] }>; tags: FacetCount[] } | undefined,
  currentTags: readonly FacetCount[] | undefined,
  selected: readonly string[],
  query: string,
): Array<{ title: string; tags: Option[] }> {
  const now = new Map((currentTags ?? []).map((t) => [t.value, t.count]));
  const groups = available?.tagGroups?.length ? available.tagGroups : available?.tags.length ? [{ group: "", tags: available.tags }] : [];
  const shown = new Set(groups.flatMap((g) => g.tags.map((t) => t.value)));
  const strays = selected.filter((t) => !shown.has(t)).map((value) => ({ value, count: now.get(value) ?? 0 }));
  const sections = [
    ...(strays.length ? [{ title: "Selected", tags: strays }] : []),
    ...groups.map((g) => ({ title: g.group.replace(/^./, (c) => c.toUpperCase()), tags: g.tags.map((t) => ({ value: t.value, count: now.get(t.value) ?? 0 })) })),
  ];
  const q = query.trim().toLowerCase();
  return sections.map((s) => ({ ...s, tags: s.tags.filter((t) => !q || t.value.toLowerCase().includes(q)) })).filter((s) => s.tags.length > 0);
}
