"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DatePicker, MonthPicker } from "@/components/ui/date-picker";
import { useBrandStore } from "@/lib/stores/brand-store";
import { EventNameCheck } from "./event-name-check";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { Textarea } from "@/components/ui/textarea";
import { parseHandles } from "@/lib/publishing/collab-suggestions";
import { EVENT_TYPE_OPTIONS, RIGHTS_OPTIONS, eventChanges, handlesText, type AssetEvent } from "./event-types";

interface Props {
  event: AssetEvent;
  onClose: () => void;
  onSaved?: (event: AssetEvent) => void;
}

/** Edit one event. Saving name or month renames it for every asset of the event; a taken name is reported in the form. */
export function EventEditDialog({ event, onClose, onSaved }: Props) {
  const queryClient = useQueryClient();
  const brandId = useBrandStore((s) => s.active?.id);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [form, setForm] = useState({
    name: event.name,
    eventDate: event.eventDate ?? "",
    month: event.month ?? "",
    client: event.client ?? "",
    eventType: event.eventType ?? "",
    usageRights: event.usageRights ?? "",
    notes: event.notes ?? "",
  });
  const [handlesInput, setHandlesInput] = useState(() => handlesText(event.instagramHandles));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [retagging, setRetagging] = useState(false);
  const set = (k: keyof typeof form) => (v: string) => {
    setError(null);
    setForm((f) => ({ ...f, [k]: v, ...(k === "eventDate" && v && !f.month ? { month: v.slice(0, 7) } : {}) }));
  };

  async function save() {
    const body: Record<string, unknown> = { ...eventChanges(event, form) };
    const handles = parseHandles(handlesInput);
    if (!handles.ok) return setError(handles.problem);
    if (handles.handles.join(",") !== (event.instagramHandles ?? []).join(",")) body.instagramHandles = handles.handles;
    if (Object.keys(body).length === 0) return onClose();
    if (body.name === "") return setError("The event needs a name.");
    setSaving(true);
    try {
      const res = await fetch(`/api/assets/events/${event.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (res.status === 409) return setError("Another event already has that name. Pick a different name.");
      if (!res.ok) return setError("Could not save. Check the date and month and try again.");
      const d = (await res.json()) as { event: Omit<AssetEvent, "assetCount"> };
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
      toast.success("Event saved");
      onSaved?.({ ...d.event, instagramHandles: d.event.instagramHandles ?? [], assetCount: event.assetCount });
      onClose();
    } catch {
      setError("Could not save. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  /** "Tag these again": the event's assets go through the tagger again with the saved notes (up to 50 per click). */
  async function retag() {
    if (!brandId) return;
    setRetagging(true);
    try {
      const res = await fetch("/api/assets/retag", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ brandId, eventId: event.id }) });
      if (!res.ok) return void toast.error("Could not start tagging. Try again.");
      const d = (await res.json()) as { queued: number; remaining?: number };
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
      if (d.queued === 0) toast.message("Nothing to tag again. Assets still tagging are skipped.");
      else toast.success(`Tagging ${d.queued.toLocaleString("en-US")} ${d.queued === 1 ? "asset" : "assets"} again${d.remaining ? `. ${d.remaining.toLocaleString("en-US")} more: click again when these finish.` : "."}`);
    } catch {
      toast.error("Could not start tagging. Check your connection and try again.");
    } finally {
      setRetagging(false);
    }
  }

  async function remove() {
    if (!brandId) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/assets/events/${event.id}?brandId=${brandId}`, { method: "DELETE" });
      if (!res.ok) {
        setConfirmingDelete(false);
        return setError("Could not delete the event. Try again.");
      }
      void queryClient.invalidateQueries({ queryKey: ["assets", "events"] });
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
      toast.success("Event deleted");
      setConfirmingDelete(false);
      onClose();
    } catch {
      setConfirmingDelete(false);
      setError("Could not delete the event. Check your connection and try again.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit event</DialogTitle>
          <DialogDescription>Applies to all {event.assetCount.toLocaleString("en-US")} assets in this event. Set the usage rights once here.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="ev-name">Name</Label>
            <Input id="ev-name" value={form.name} maxLength={160} onChange={(e) => set("name")(e.target.value)} aria-invalid={error?.includes("name") ?? false} />
            {brandId && <EventNameCheck brandId={brandId} name={form.name} onUse={set("name")} />}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ev-date">Date</Label>
              <DatePicker id="ev-date" value={form.eventDate || null} onChange={(v) => set("eventDate")(v ?? "")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ev-month">Month</Label>
              <MonthPicker id="ev-month" value={form.month || null} onChange={(v) => set("month")(v ?? "")} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ev-client">Client</Label>
            <Input id="ev-client" value={form.client} maxLength={160} onChange={(e) => set("client")(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ev-instagram">Instagram accounts</Label>
            <Input id="ev-instagram" value={handlesInput} maxLength={400} autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="@client, @venue" aria-describedby="ev-instagram-help" onChange={(e) => { setError(null); setHandlesInput(e.target.value); }} />
            <p id="ev-instagram-help" className="text-xs text-muted-foreground">
              Separate with commas. Put the client&apos;s account first. They are suggested in &quot;Collab with&quot; when a post uses footage from this event.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ev-type">Event type</Label>
              <OptionSelect id="ev-type" className="w-full" value={form.eventType} onChange={set("eventType")} noneLabel="Not set" options={EVENT_TYPE_OPTIONS.map(([value, label]) => ({ value, label }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ev-rights">Usage rights</Label>
              <OptionSelect id="ev-rights" className="w-full" value={form.usageRights} onChange={set("usageRights")} noneLabel="Not set" options={RIGHTS_OPTIONS.map(([value, label]) => ({ value, label }))} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ev-notes">Notes</Label>
            <Textarea id="ev-notes" rows={3} maxLength={4000} value={form.notes} onChange={(e) => set("notes")(e.target.value)} aria-describedby="ev-notes-help" />
            <p id="ev-notes-help" className="text-xs text-muted-foreground">
              What was served and anything the tagger should know. Example: Hot apple cider in white pumpkins.
            </p>
            {event.assetCount > 0 && (
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => void retag()} disabled={retagging || saving || !brandId || Object.keys(eventChanges(event, form)).length > 0}>
                  {retagging && <Loader2 className="animate-spin" aria-hidden />}
                  {retagging ? "Starting…" : "Tag these again"}
                </Button>
                {Object.keys(eventChanges(event, form)).length > 0 && <span className="text-xs text-muted-foreground">Save first, then tag again.</span>}
              </div>
            )}
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive sm:mr-auto" onClick={() => setConfirmingDelete(true)} disabled={saving || !brandId}>
              <Trash2 aria-hidden /> Delete
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <Dialog open={confirmingDelete} onOpenChange={(o) => !o && !deleting && setConfirmingDelete(false)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Delete this event?</DialogTitle>
          <DialogDescription>{event.assetCount > 0 ? `Its ${event.assetCount.toLocaleString("en-US")} ${event.assetCount === 1 ? "asset stays" : "assets stay"} in the library without an event.` : "It has no assets."}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setConfirmingDelete(false)} disabled={deleting}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" onClick={() => void remove()} disabled={deleting}>
            {deleting ? "Deleting…" : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}
