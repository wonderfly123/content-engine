"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Clapperboard, Heart, Instagram, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { assetKindValues, type AssetKind } from "@/lib/db/enums";
import {
  EVENT_TYPE_LABEL, ORIENTATION_LABEL, ORIENTATION_VALUES, RIGHTS_LABEL, RIGHTS_VALUES, SOURCE_LABEL, SOURCE_VALUES,
  activeFilterCount, labelOf, monthLabel, toggle, type AssetFilters,
} from "@/app/(brand)/assets/filters";
import { KIND_LABEL } from "./kind-icon";
import { eventOptions, groupShown, isGroupOpen, optionsFor, panelHides, splitTagSections, stickOpen, type Option as Opt } from "./facet-options";
import type { AssetFacets } from "./use-asset-library";
import { HoverTip } from "@/components/ui/hover-tip";

interface Props {
  facets: AssetFacets | null;
  filters: AssetFilters;
  onChange: (patch: Partial<AssetFilters>) => void;
  onClear: () => void;
}

const count = (n: number) => n.toLocaleString("en-US");

function Group({ title, children, open, onToggle, badge }: { title: string; children: ReactNode; open: boolean; onToggle: (open: boolean) => void; badge?: number }) {
  return (
    <details open={open} onToggle={(e) => onToggle(e.currentTarget.open)} className="border-b px-3 py-2 last:border-b-0">
      <summary className="cursor-pointer select-none py-1 text-sm font-medium">
        {title}
        {badge ? <span className="ml-1.5 rounded-full bg-primary px-1.5 py-0.5 text-[10px] text-primary-foreground">{badge}</span> : null}
      </summary>
      <div className="pb-2 pt-1">{children}</div>
    </details>
  );
}

function Option({ label, n, checked, onToggle, name }: { label: string; n?: number; checked: boolean; onToggle: () => void; name?: "radio" | "checkbox" }) {
  return (
    <label className={cn("flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-accent", n === 0 && !checked && "opacity-50")}>
      <input type={name ?? "checkbox"} checked={checked} onChange={onToggle} className="h-3.5 w-3.5 accent-primary" />
      <HoverTip content={label}><span className="min-w-0 flex-1 truncate">
        {label}
      </span></HoverTip>
      {n != null && <span className="text-xs tabular-nums text-muted-foreground">{count(n)}</span>}
    </label>
  );
}

/** Options of one group; the ones the other filters rule out stay listed, dimmed. */
function Options({ options, labels, selected, onToggle, radio }: { options: Opt[]; labels?: Record<string, string>; selected: readonly string[]; onToggle: (v: string) => void; radio?: boolean }) {
  return (
    <>
      {options.map((o) => (
        <Option key={o.value} name={radio ? "radio" : undefined} label={labels ? labelOf(labels, o.value) : o.value} n={o.count} checked={selected.includes(o.value)} onToggle={() => onToggle(o.value)} />
      ))}
    </>
  );
}

function PanelBody({ facets, filters, onChange, onClear }: Props) {
  const [eventQuery, setEventQuery] = useState("");
  const [tagQuery, setTagQuery] = useState("");
  // Open state per group, kept here so a refetch of the counts never resets it.
  const [openState, setOpenState] = useState<Record<string, boolean>>({});
  const f = filters;
  // What the whole library offers decides which groups exist; an older server without it falls back to the filtered lists.
  const av = facets?.available ?? facets ?? undefined;
  const panel = facets?.panel;
  const tagSplit = useMemo(() => splitTagSections(av, facets?.tags, f.tags, tagQuery, panel?.sections), [av, facets?.tags, f.tags, tagQuery, panel]);

  const selectedBy: Record<string, number> = {
    type: f.kind ? 1 : 0, event: f.eventIds.length + f.months.length, client: f.clients.length, orientation: f.orientations.length,
    eventType: f.eventTypes.length, source: f.sources.length, rights: f.rights.length, person: f.personIds.length, date: (f.capturedFrom ? 1 : 0) + (f.capturedTo ? 1 : 0), tags: facets ? tagSplit.restSelected : 0, posted: f.posted ? 1 : 0,
    ...Object.fromEntries(tagSplit.sections.map((s) => [s.id, s.selected])),
  };
  const hidden = (id: Parameters<typeof panelHides>[1]) => panelHides(panel, id, selectedBy[id]);
  const selectedKey = JSON.stringify(selectedBy);
  useEffect(() => setOpenState((s) => stickOpen(s, selectedBy)), [selectedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const groupProps = (id: string) => ({ open: isGroupOpen(openState[id], selectedBy[id] ?? 0), onToggle: (open: boolean) => setOpenState((s) => (s[id] === open ? s : { ...s, [id]: open })), badge: selectedBy[id] });

  const pickedCount = facets?.picked ?? 0;
  const needsTaggingCount = facets?.needsTagging ?? 0;
  const finishedCount = facets?.finished ?? 0;
  const postedCount = facets?.posted ?? 0;

  const kindOptions = useMemo(() => optionsFor(assetKindValues, av?.kinds, facets?.kinds, f.kind ? [f.kind] : []).filter((o) => o.value !== "audio"), [av?.kinds, facets?.kinds, f.kind]); // audio is not offered as a filter
  const events = useMemo(() => eventOptions(av?.events, facets?.events, f.eventIds), [av?.events, facets?.events, f.eventIds]);
  const monthGroups = useMemo(() => {
    const q = eventQuery.trim().toLowerCase();
    const groups: Array<{ month: string | null; events: Array<{ id: string; name: string; count: number }> }> = [];
    for (const e of events) {
      if (q && !e.name.toLowerCase().includes(q)) continue;
      let g = groups[groups.length - 1];
      if (!g || g.month !== e.month) {
        g = { month: e.month, events: [] };
        groups.push(g);
      }
      g.events.push({ id: e.id, name: e.name, count: e.count });
    }
    return groups;
  }, [events, eventQuery]);
  const everyTagHint = f.tags.length > 1 && <p className="mt-1 px-1 text-xs text-muted-foreground">Assets must have every selected tag.</p>;

  const filtering = activeFilterCount(f) > 0;
  const vocab = (order: readonly string[], key: "orientations" | "eventTypes" | "sources" | "rights" | "clients", selected: string[]) => optionsFor(order, av?.[key], facets?.[key], selected);

  return (
    <div>
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-sm font-semibold">Filters</span>
        {filtering && (
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onClear}>
            Clear all
          </Button>
        )}
      </div>

      <div className="border-b px-3 py-2">
        <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-accent">
          <input type="checkbox" checked={f.picked} onChange={() => onChange({ picked: !f.picked })} className="h-3.5 w-3.5 accent-primary" />
          <Heart className="h-3.5 w-3.5 text-rose-500" aria-hidden />
          <span className="flex-1">My picks</span>
          {facets && <span className="text-xs tabular-nums text-muted-foreground">{count(pickedCount)}</span>}
        </label>
        <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-accent">
          <input type="checkbox" checked={f.finished} onChange={() => onChange({ finished: !f.finished })} className="h-3.5 w-3.5 accent-primary" />
          <Clapperboard className="h-3.5 w-3.5 text-emerald-600" aria-hidden />
          <span className="flex-1">Finished videos</span>
          {facets && <span className="text-xs tabular-nums text-muted-foreground">{count(finishedCount)}</span>}
        </label>
        {(needsTaggingCount > 0 || f.needsTagging) && (
          <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-accent">
            <input type="checkbox" checked={f.needsTagging} onChange={() => onChange({ needsTagging: !f.needsTagging })} className="h-3.5 w-3.5 accent-primary" />
            <AlertTriangle className="h-3.5 w-3.5 text-destructive" aria-hidden />
            <span className="flex-1">Needs review ({count(needsTaggingCount)})</span>
          </label>
        )}
      </div>

      {!facets ? (
        // Only on the very first load: after that the previous panel stays up while new counts arrive.
        <div className="space-y-3 px-3 py-3" aria-busy="true" aria-label="Loading filters">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-5 w-full" />
          ))}
        </div>
      ) : (
      <>
      {groupShown(kindOptions.filter((o) => (av?.kinds ?? []).some((k) => k.value === o.value)), f.kind ? 1 : 0) && (
        <Group title="Type" {...groupProps("type")}>
          <Options radio options={kindOptions} labels={KIND_LABEL} selected={f.kind ? [f.kind] : []} onToggle={(v) => onChange({ kind: f.kind === v ? null : (v as AssetKind) })} />
        </Group>
      )}

      {tagSplit.sections.map((s) => (
        <Group key={s.id} title={s.title} {...groupProps(s.id)}>
          <div className="max-h-64 overflow-auto pr-1">
            <Options options={s.tags} selected={f.tags} onToggle={(v) => onChange({ tags: toggle(f.tags, v) })} />
          </div>
        </Group>
      ))}
      {tagSplit.sections.length > 0 && everyTagHint && <div className="border-b px-3 pb-2">{everyTagHint}</div>}

      {!hidden("event") && groupShown(av?.events, f.eventIds.length + f.months.length) && (
        <Group title="Event" {...groupProps("event")}>
          {events.length > 12 && <Input value={eventQuery} onChange={(e) => setEventQuery(e.target.value)} placeholder="Find an event" aria-label="Find an event" className="mb-2 h-8 text-sm" />}
          {monthGroups.length === 0 ? (
            <p className="text-xs text-muted-foreground">{eventQuery ? "No event matches." : "No events yet."}</p>
          ) : (
            <div className="max-h-80 space-y-1 overflow-auto pr-1">
              {monthGroups.map((g) => {
                const hasSelected = g.events.some((e) => f.eventIds.includes(e.id)) || (g.month != null && f.months.includes(g.month));
                const id = `month:${g.month ?? "none"}`;
                return (
                  <details key={g.month ?? "none"} open={openState[id] ?? (hasSelected || eventQuery !== "")} onToggle={(e) => { const open = e.currentTarget.open; setOpenState((s) => (s[id] === open ? s : { ...s, [id]: open })); }}>
                    <summary className="cursor-pointer select-none py-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      {monthLabel(g.month)} <span className="tabular-nums normal-case">({count(g.events.reduce((s, e) => s + e.count, 0))})</span>
                    </summary>
                    {g.month && <Option label={`All of ${monthLabel(g.month)}`} checked={f.months.includes(g.month)} onToggle={() => onChange({ months: toggle(f.months, g.month as string) })} />}
                    {g.events.map((e) => (
                      <Option key={e.id} label={e.name} n={e.count} checked={f.eventIds.includes(e.id)} onToggle={() => onChange({ eventIds: toggle(f.eventIds, e.id) })} />
                    ))}
                  </details>
                );
              })}
            </div>
          )}
        </Group>
      )}

      {/* Shown with even one person: a brand may have only its owner on camera. */}
      {((av?.people?.length ?? 0) > 0 || f.personIds.length > 0) && (
        <Group title="People" {...groupProps("person")}>
          <div className="max-h-48 overflow-auto pr-1">
            {(av?.people ?? []).map((p) => (
              <Option key={p.id} label={p.name} n={facets?.people?.find((x) => x.id === p.id)?.count ?? 0} checked={f.personIds.includes(p.id)} onToggle={() => onChange({ personIds: toggle(f.personIds, p.id) })} />
            ))}
          </div>
          {f.personIds.length > 1 && <p className="mt-1 px-1 text-xs text-muted-foreground">Assets must have every selected person.</p>}
        </Group>
      )}

      {!hidden("client") && groupShown(av?.clients, f.clients.length) && (
        <Group title="Client" {...groupProps("client")}>
          <div className="max-h-48 overflow-auto pr-1">
            <Options options={vocab([], "clients", f.clients)} selected={f.clients} onToggle={(v) => onChange({ clients: toggle(f.clients, v) })} />
          </div>
        </Group>
      )}

      {!hidden("orientation") && groupShown(av?.orientations, f.orientations.length) && (
        <Group title="Orientation" {...groupProps("orientation")}>
          <Options options={vocab(ORIENTATION_VALUES, "orientations", f.orientations)} labels={ORIENTATION_LABEL} selected={f.orientations} onToggle={(v) => onChange({ orientations: toggle(f.orientations, v) })} />
        </Group>
      )}

      {!hidden("eventType") && groupShown(av?.eventTypes, f.eventTypes.length) && (
        <Group title="Event type" {...groupProps("eventType")}>
          <Options options={vocab(Object.keys(EVENT_TYPE_LABEL), "eventTypes", f.eventTypes)} labels={EVENT_TYPE_LABEL} selected={f.eventTypes} onToggle={(v) => onChange({ eventTypes: toggle(f.eventTypes, v) })} />
        </Group>
      )}

      {!hidden("source") && groupShown(av?.sources, f.sources.length) && (
        <Group title="Shot on" {...groupProps("source")}>
          <Options options={vocab(SOURCE_VALUES, "sources", f.sources)} labels={SOURCE_LABEL} selected={f.sources} onToggle={(v) => onChange({ sources: toggle(f.sources, v) })} />
        </Group>
      )}

      {!hidden("rights") && groupShown(av?.rights, f.rights.length) && (
        <Group title="Usage rights" {...groupProps("rights")}>
          <Options options={vocab(RIGHTS_VALUES, "rights", f.rights)} labels={RIGHTS_LABEL} selected={f.rights} onToggle={(v) => onChange({ rights: toggle(f.rights, v) })} />
        </Group>
      )}

      {!hidden("date") && (
        <Group title="Capture date" {...groupProps("date")}>
          <div className="space-y-2 px-1 text-sm">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="captured-from">From</label>
              <DatePicker id="captured-from" value={f.capturedFrom || null} max={f.capturedTo || undefined} onChange={(v) => onChange({ capturedFrom: v ?? "" })} className="h-8 w-40 text-sm" />
            </div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="captured-to">To</label>
              <DatePicker id="captured-to" value={f.capturedTo || null} min={f.capturedFrom || undefined} onChange={(v) => onChange({ capturedTo: v ?? "" })} className="h-8 w-40 text-sm" />
            </div>
          </div>
        </Group>
      )}

      {tagSplit.hasRest && (
        <Group title="Tags" {...groupProps("tags")}>
          {(tagSplit.restSize > 10 || tagQuery) && <Input value={tagQuery} onChange={(e) => setTagQuery(e.target.value)} placeholder="Find a tag" aria-label="Find a tag" className="mb-2 h-8 text-sm" />}
          {tagSplit.rest.length === 0 ? (
            <p className="text-xs text-muted-foreground">{tagQuery ? "No tag matches." : "No tags yet."}</p>
          ) : (
            <div className="max-h-64 overflow-auto pr-1">
              {tagSplit.rest.map((sec) => (
                <div key={sec.title} className="mb-1">
                  {sec.title && <p className="px-1 pb-0.5 pt-1.5 text-xs font-medium text-muted-foreground">{sec.title}</p>}
                  <Options options={sec.tags} selected={f.tags} onToggle={(v) => onChange({ tags: toggle(f.tags, v) })} />
                </div>
              ))}
            </div>
          )}
          {tagSplit.sections.length === 0 && everyTagHint}
        </Group>
      )}
      <Group title="Instagram" {...groupProps("posted")}>
        <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-accent">
          <input type="checkbox" checked={f.posted} onChange={() => onChange({ posted: !f.posted })} className="h-3.5 w-3.5 accent-primary" />
          <Instagram className="h-3.5 w-3.5 text-sky-600" aria-hidden />
          <span className="flex-1">Posted</span>
          <span className="text-xs tabular-nums text-muted-foreground">{count(postedCount)}</span>
        </label>
      </Group>
      </>
      )}
    </div>
  );
}

/** Left column on wide screens; below `lg` a Filters button shows the same groups above the grid. */
export function AssetFacetPanel(props: Props) {
  const [open, setOpen] = useState(false);
  const n = activeFilterCount(props.filters);
  return (
    <>
      <div className="lg:hidden">
        <Button variant="outline" size="sm" aria-expanded={open} aria-controls="asset-facets" onClick={() => setOpen((o) => !o)}>
          <SlidersHorizontal className="mr-1.5 h-4 w-4" aria-hidden />
          Filters{n > 0 ? ` (${n})` : ""}
        </Button>
      </div>
      <aside id="asset-facets" aria-label="Filter assets" className={cn("w-full shrink-0 rounded-lg border bg-card lg:sticky lg:top-0 lg:block lg:max-h-[calc(100vh-9rem)] lg:w-64 lg:self-start lg:overflow-auto", open ? "block" : "hidden")}>
        <PanelBody {...props} />
      </aside>
    </>
  );
}
