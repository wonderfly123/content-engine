"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, RefreshCw, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  EVENT_TYPE_LABEL, ORIENTATION_LABEL, RIGHTS_LABEL, SOURCE_LABEL, SORTS,
  activeFilterCount, labelOf, monthLabel, type AssetFilters, type AssetSort,
} from "@/app/(brand)/assets/filters";
import { OptionSelect } from "@/components/ui/option-select";
import { useCan } from "@/lib/stores/brand-store";
import { KIND_LABEL } from "./kind-icon";
import { useBrandPeople } from "./people-types";
import type { AssetFacets } from "./use-asset-library";

const SORT_LABEL: Record<AssetSort, string> = { newest: "Newest first", oldest: "Oldest first", event: "By event", captured: "Capture date" };

interface Props {
  filters: AssetFilters;
  /** Event names for the chips (the filter holds ids); optional while the counts load. */
  facets?: AssetFacets | null;
  onChange: (patch: Partial<AssetFilters>) => void;
  onClear: () => void;
  /** The brand shown; "Tag again" (in the Needs review view) acts on its assets that need review. */
  brandId?: string;
  total: number;
  shown: number;
  loading: boolean;
}

function Chip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <Badge variant="secondary" className="gap-1 pr-1">
      {label}
      <button type="button" aria-label={`Remove filter ${label}`} onClick={onRemove} className="rounded-full p-0.5 hover:bg-background/60">
        <X className="h-3 w-3" aria-hidden />
      </button>
    </Badge>
  );
}

/** "Tag again" for every asset whose tagging failed (the server takes up to 50 a time and says how many are left). */
function TagAgainButton({ brandId }: { brandId: string }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch("/api/assets/retag", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ brandId, failed: true }) });
      if (!res.ok) throw new Error();
      const body = (await res.json()) as { queued?: number; remaining?: number };
      setNote(body.remaining ? `Tagging ${body.queued ?? 0} now; ${body.remaining} more are left. Press again once these finish.` : null);
    } catch {
      setNote("Could not start tagging. Try again.");
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["assets"] });
      setBusy(false);
    }
  }
  return (
    <div className="flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void run()}>
        {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
        Tag again
      </Button>
      {note && <span className="text-xs text-muted-foreground" aria-live="polite">{note}</span>}
    </div>
  );
}

/** Result count, sort, and the active filters as removable chips. */
export function AssetFilterBar({ filters, facets, onChange, onClear, brandId, total, shown, loading }: Props) {
  const without = <T,>(list: T[], v: T) => list.filter((x) => x !== v);
  const people = useBrandPeople(filters.personIds.length > 0 ? brandId : undefined);
  const canEdit = useCan("edit", brandId);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {loading ? "Loading…" : `${total.toLocaleString("en-US")} ${total === 1 ? "asset" : "assets"}${shown < total ? ` (showing ${shown.toLocaleString("en-US")})` : ""}`}
        </p>
        <div className="flex items-center gap-2">
          {canEdit && filters.needsTagging && brandId && total > 0 && <TagAgainButton brandId={brandId} />}
          <OptionSelect
            id="asset-sort"
            ariaLabel="Sort by"
            size="sm"
            value={filters.sort}
            onChange={(v) => onChange({ sort: v as AssetSort })}
            options={SORTS.map((s) => ({ value: s, label: SORT_LABEL[s] }))}
          />
        </div>
      </div>
      {activeFilterCount(filters) > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {filters.search && <Chip label={`“${filters.search}”`} onRemove={() => onChange({ search: "" })} />}
          {filters.kind && <Chip label={KIND_LABEL[filters.kind]} onRemove={() => onChange({ kind: null })} />}
          {filters.needsTagging && <Chip label="Needs review" onRemove={() => onChange({ needsTagging: false })} />}
          {filters.finished && <Chip label="Finished videos" onRemove={() => onChange({ finished: false })} />}
          {filters.posted && <Chip label="Posted" onRemove={() => onChange({ posted: false })} />}
          {filters.assetIds.length > 0 && <Chip label={`Clips of one video (${filters.assetIds.length})`} onRemove={() => onChange({ assetIds: [] })} />}
          {filters.picked && <Chip label="My picks" onRemove={() => onChange({ picked: false })} />}
          {filters.eventIds.map((id) => (
            <Chip key={`e-${id}`} label={(facets?.available?.events ?? facets?.events)?.find((e) => e.id === id)?.name ?? "Event"} onRemove={() => onChange({ eventIds: without(filters.eventIds, id) })} />
          ))}
          {filters.personIds.map((id) => (
            <Chip key={`p-${id}`} label={people.data?.find((p) => p.id === id)?.name ?? "Person"} onRemove={() => onChange({ personIds: without(filters.personIds, id) })} />
          ))}
          {filters.clients.map((v) => (
            <Chip key={`c-${v}`} label={v} onRemove={() => onChange({ clients: without(filters.clients, v) })} />
          ))}
          {filters.eventTypes.map((v) => (
            <Chip key={`et-${v}`} label={labelOf(EVENT_TYPE_LABEL, v)} onRemove={() => onChange({ eventTypes: without(filters.eventTypes, v) })} />
          ))}
          {filters.orientations.map((v) => (
            <Chip key={`o-${v}`} label={labelOf(ORIENTATION_LABEL, v)} onRemove={() => onChange({ orientations: without(filters.orientations, v) })} />
          ))}
          {filters.sources.map((v) => (
            <Chip key={`so-${v}`} label={labelOf(SOURCE_LABEL, v)} onRemove={() => onChange({ sources: without(filters.sources, v) })} />
          ))}
          {filters.rights.map((v) => (
            <Chip key={`r-${v}`} label={`Rights: ${labelOf(RIGHTS_LABEL, v)}`} onRemove={() => onChange({ rights: without(filters.rights, v) })} />
          ))}
          {filters.capturedFrom && <Chip label={`From ${filters.capturedFrom}`} onRemove={() => onChange({ capturedFrom: "" })} />}
          {filters.capturedTo && <Chip label={`To ${filters.capturedTo}`} onRemove={() => onChange({ capturedTo: "" })} />}
          {filters.months.map((m) => (
            <Chip key={`m-${m}`} label={monthLabel(m)} onRemove={() => onChange({ months: without(filters.months, m) })} />
          ))}
          {filters.tags.map((t) => (
            <Chip key={`t-${t}`} label={`#${t}`} onRemove={() => onChange({ tags: without(filters.tags, t) })} />
          ))}
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onClear}>
            Clear all
          </Button>
        </div>
      )}
    </div>
  );
}
