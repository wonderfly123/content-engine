/**
 * Pure rules for the filter panel: which groups and options to show, and which groups are open.
 * `available` is what exists in the brand's whole library; `counts` is how many assets each option gives
 * with every other filter applied (the group's own filter left out).
 */
import type { PanelConfig } from "@/lib/assets/tag-vocabulary";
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

/** A group the brand hides stays on screen while something in it is selected, so it can always be unticked. */
export const panelHides = (panel: PanelConfig | null | undefined, id: PanelConfig["hide"][number], selectedCount: number): boolean =>
  selectedCount === 0 && (panel?.hide.includes(id) ?? false);

export interface TagPanelSection {
  /** Key for open state and badge: `tag:<group>`. */
  id: string;
  title: string;
  tags: Option[];
  selected: number;
}

/**
 * Splits the tags between the brand's own panel sections (in the order given) and the combined "Tags" group, which keeps
 * the other tag groups and selected tags found in no group. Without sections everything stays in "Tags".
 */
export function splitTagSections(
  available: Parameters<typeof tagSectionsFor>[0],
  currentTags: readonly FacetCount[] | undefined,
  selected: readonly string[],
  query: string,
  sections: Record<string, string> | undefined,
): { sections: TagPanelSection[]; rest: ReturnType<typeof tagSectionsFor>; restSelected: number; restSize: number; hasRest: boolean } {
  const entries = Object.entries(sections ?? {});
  if (entries.length === 0) {
    const rest = tagSectionsFor(available, currentTags, selected, query);
    return { sections: [], rest, restSelected: selected.length, restSize: available?.tags.length ?? 0, hasRest: groupShown(available?.tags, selected.length) };
  }
  const now = new Map((currentTags ?? []).map((t) => [t.value, t.count]));
  const own = entries.flatMap(([group, title]) => {
    const found = available?.tagGroups?.find((g) => g.group === group);
    if (!found) return [];
    const tags = found.tags.map((t) => ({ value: t.value, count: now.get(t.value) ?? 0 }));
    return [{ id: `tag:${group}`, title, tags, selected: tags.filter((t) => selected.includes(t.value)).length }];
  });
  const taken = new Set(own.flatMap((s) => s.tags.map((t) => t.value)));
  const others = available && { tags: available.tags.filter((t) => !taken.has(t.value)), tagGroups: available.tagGroups?.filter((g) => !Object.hasOwn(sections!, g.group)) };
  const otherSelected = selected.filter((t) => !taken.has(t));
  return {
    sections: own,
    rest: tagSectionsFor(others, currentTags, otherSelected, query),
    restSelected: otherSelected.length,
    restSize: others?.tags.length ?? 0,
    hasRest: tagSectionsFor(others, currentTags, otherSelected, "").length > 0,
  };
}
