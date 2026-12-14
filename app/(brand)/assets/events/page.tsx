"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Pencil } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EventEditDialog } from "@/components/assets/event-edit-dialog";
import { handlesText, useAssetEvents, type AssetEvent } from "@/components/assets/event-types";
import { useBrandStore, useCan } from "@/lib/stores/brand-store";
import { EVENT_TYPE_LABEL, RIGHTS_LABEL, labelOf, monthLabel } from "../filters";
import { HoverTip } from "@/components/ui/hover-tip";

export default function AssetEventsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
      <EventsList />
    </Suspense>
  );
}

function EventsList() {
  const brand = useBrandStore((s) => s.active);
  const brandsLoaded = useBrandStore((s) => s.loaded);
  const events = useAssetEvents(brand?.id);
  // A Viewer sees the events but cannot edit them.
  const canEdit = useCan("edit");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<AssetEvent | null>(null);

  // /assets/events?edit=<id> (the detail page's "Edit event" link) opens that event's form.
  const editId = useSearchParams().get("edit");
  useEffect(() => {
    const target = editId ? events.data?.find((e) => e.id === editId) : null;
    if (target && canEdit) setEditing(target);
  }, [editId, events.data, canEdit]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (events.data ?? []).filter((e) => !q || e.name.toLowerCase().includes(q) || (e.client ?? "").toLowerCase().includes(q));
  }, [events.data, query]);

  if (!brand) return <p className="text-sm text-muted-foreground">{brandsLoaded ? "No brand selected." : "Loading…"}</p>;

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <Link href="/assets" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Back to library
      </Link>
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">Events</h2>
        <p className="mt-1 text-sm text-muted-foreground">Set the client, type and usage rights once per event. Every asset in the event follows.</p>
      </div>
      <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find an event or client" aria-label="Find an event or client" />

      {events.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : events.error ? (
        <div role="alert" className="flex items-center justify-between rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
          {(events.error as Error).message}
          <Button size="sm" variant="outline" onClick={() => void events.refetch()}>
            Try again
          </Button>
        </div>
      ) : shown.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">{query ? "No event matches." : "No events yet. They appear when assets are filed under an event."}</div>
      ) : (
        <ul className="divide-y rounded-lg border">
          {shown.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1 basis-64">
                <HoverTip content={e.name}><p className="truncate font-medium">
                  {e.name}
                </p></HoverTip>
                <p className="truncate text-xs text-muted-foreground">
                  {[e.eventDate ?? (e.month ? monthLabel(e.month) : "No date"), e.client, e.eventType ? labelOf(EVENT_TYPE_LABEL, e.eventType) : null].filter(Boolean).join(" · ")}
                </p>
                {e.instagramHandles.length > 0 && <p className="truncate text-xs text-muted-foreground">{handlesText(e.instagramHandles)}</p>}
              </div>
              <Badge variant={e.usageRights ? "secondary" : "outline"} className={e.usageRights ? "" : "text-muted-foreground"}>
                Rights: {labelOf(RIGHTS_LABEL, e.usageRights ?? "unset")}
              </Badge>
              <Link href={`/assets?eventId=${e.id}`} className="text-sm tabular-nums hover:underline" aria-label={`View ${e.assetCount} assets of ${e.name}`}>
                {e.assetCount.toLocaleString("en-US")} {e.assetCount === 1 ? "asset" : "assets"}
              </Link>
              {canEdit && (
                <Button variant="outline" size="sm" onClick={() => setEditing(e)} aria-label={`Edit ${e.name}`}>
                  <Pencil className="mr-1 h-3.5 w-3.5" aria-hidden /> Edit
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && <EventEditDialog key={editing.id} event={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
