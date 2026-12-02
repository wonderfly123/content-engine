"use client";

import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { TagPicker } from "@/components/ui/tag-picker";
import { EVENT_TYPE_OPTIONS } from "@/components/assets/event-types";
import { useVocabulary } from "@/components/assets/use-vocabulary";
import type { BatchForm, EventFacts, NameCheck } from "@/lib/assets/batch-form";
import { findEvent, withEventValues } from "@/lib/assets/batch-form";

const SOURCES = [
  { value: "iphone", label: "iPhone" },
  { value: "pro_camera", label: "Pro camera" },
];

interface Props {
  brandId: string;
  form: BatchForm;
  onChange: (f: BatchForm) => void;
  events: readonly EventFacts[];
  check: NameCheck;
  onCheckName: () => void;
  onUseExisting: (name: string) => void;
  onKeepDuplicate: () => void;
  onUseSuggestion: (name: string) => void;
  onKeepMine: () => void;
  disabled?: boolean;
}

/**
 * Set once for the whole batch (never per file): event, and optionally client, event type, event date, source and tags.
 * For an existing event the client/type/date show its current values, and changes edit the event. For a new event they go
 * with the upload. Typing a new name shows the near-duplicate / cleaner banner before anything uploads.
 */
export function BatchFormFields({ brandId, form, onChange, events, check, onCheckName, onUseExisting, onKeepDuplicate, onUseSuggestion, onKeepMine, disabled }: Props) {
  const { groups, meanings } = useVocabulary(brandId);
  const existing = findEvent(events, form.eventName);
  const typedNew = form.eventName.trim() !== "" && !existing;
  const set = (patch: Partial<BatchForm>) => onChange({ ...form, ...patch });

  return (
    <fieldset className="space-y-3 rounded-lg border p-3" disabled={disabled}>
      <legend className="px-1 text-sm font-medium">For this whole batch</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="upload-event">Event (optional)</Label>
          <div className="flex gap-2">
            <Combobox
              id="upload-event"
              value={form.eventName}
              onChange={(name) => onChange(withEventValues({ ...form, eventName: name }, findEvent(events, name)))}
              options={events.map((e) => e.name)}
              placeholder="No event"
              searchPlaceholder="Find or type a new event"
              allowCreate
              clearLabel="No event"
            />
            {typedNew && (
              <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" onClick={onCheckName} disabled={check.state === "checking"}>
                {check.state === "checking" ? <Loader2 className="h-3 w-3 animate-spin" /> : null} Check name
              </Button>
            )}
          </div>
          <NameBanner check={check} onUseExisting={onUseExisting} onKeepDuplicate={onKeepDuplicate} onUseSuggestion={onUseSuggestion} onKeepMine={onKeepMine} />
          {existing && <p className="text-xs text-muted-foreground">Existing event: changes to its client, type or date below update the event.</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="upload-client">Client</Label>
          <Input id="upload-client" value={form.client} maxLength={160} onChange={(e) => set({ client: e.target.value })} placeholder="Optional" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="upload-event-type">Event type</Label>
          <OptionSelect id="upload-event-type" value={form.eventType} onChange={(v) => set({ eventType: v })} options={EVENT_TYPE_OPTIONS.map(([value, label]) => ({ value, label }))} noneLabel="Not set" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="upload-event-date">Event date</Label>
          <DatePicker id="upload-event-date" value={form.eventDate || null} onChange={(v) => set({ eventDate: v ?? "" })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="upload-source">Shot on</Label>
          <OptionSelect id="upload-source" value={form.source} onChange={(v) => set({ source: v as BatchForm["source"] })} options={SOURCES} noneLabel="Not set" />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="upload-tags">Tags for every file (optional)</Label>
          <TagPicker id="upload-tags" groups={groups} meanings={meanings} value={form.tags} onChange={(tags) => set({ tags })} placeholder="Choose from the brand's tag list" />
          <p className="text-xs text-muted-foreground">These are yours: re-tagging keeps them. The AI adds its own tags to each file.</p>
        </div>
      </div>
    </fieldset>
  );
}

function NameBanner({ check, onUseExisting, onKeepDuplicate, onUseSuggestion, onKeepMine }: Pick<Props, "check" | "onUseExisting" | "onKeepDuplicate" | "onUseSuggestion" | "onKeepMine">) {
  if (check.state === "duplicate") {
    return (
      <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
        <span>
          Did you mean <strong>{check.match}</strong>?
        </span>
        <Button type="button" size="sm" onClick={() => onUseExisting(check.match)}>
          Use that
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onKeepDuplicate}>
          Keep mine
        </Button>
      </div>
    );
  }
  if (check.state === "suggestion") {
    return (
      <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-sky-500/50 bg-sky-500/10 px-3 py-2 text-sm">
        <span>
          Suggested: <strong>{check.suggested}</strong>
          {check.reason ? <span className="text-muted-foreground"> ({check.reason})</span> : null}
        </span>
        <Button type="button" size="sm" onClick={() => onUseSuggestion(check.suggested)}>
          Use suggestion
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onKeepMine}>
          Keep mine
        </Button>
      </div>
    );
  }
  return null;
}
