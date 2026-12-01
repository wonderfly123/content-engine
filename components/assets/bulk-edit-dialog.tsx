"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { TagPicker } from "@/components/ui/tag-picker";
import type { AssetRow } from "./asset-card";
import { patchAssetSection } from "./asset-cache";
import { useAssetEvents } from "./event-types";
import { useVocabulary } from "./use-vocabulary";
import { BULK_CONCURRENCY, EMPTY_BULK, bulkPatch, bulkTouched, runLimited, type BulkForm } from "./selection";

interface Props {
  assets: AssetRow[];
  brandId: string;
  onClose: () => void;
  onDone: () => void;
}

/** Set the same event or tags on every selected asset. Only fields that were touched are sent. */
export function BulkEditDialog({ assets, brandId, onClose, onDone }: Props) {
  const queryClient = useQueryClient();
  const events = useAssetEvents(brandId);
  const [form, setForm] = useState<BulkForm>(EMPTY_BULK);
  const [progress, setProgress] = useState<number | null>(null);
  const { groups, meanings } = useVocabulary(brandId);
  const set = <K extends keyof BulkForm>(k: K) => (v: BulkForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const busy = progress !== null;

  async function apply() {
    setProgress(0);
    let skipped = 0;
    const results = await runLimited(
      assets,
      BULK_CONCURRENCY,
      (a) => {
        const body = bulkPatch(form, a.tags ?? []);
        if (Object.keys(body).length === 0) return Promise.resolve(true);
        return patchAssetSection(a.id, body).then((r) => {
          if (r.skipped) skipped++;
          return r.ok;
        });
      },
      setProgress,
    );
    const failed = results.filter((r) => !r.ok);
    void queryClient.invalidateQueries({ queryKey: ["assets"] });
    setProgress(null);
    if (failed.length === 0) {
      toast.success(`Updated ${assets.length} ${assets.length === 1 ? "asset" : "assets"}${skipped > 0 ? `. Skipped ${skipped}` : ""}`);
      onDone();
      onClose();
    } else {
      toast.error(`${failed.length} of ${assets.length} could not be saved: ${failed.slice(0, 3).map((f) => f.item.label || "Untitled").join(", ")}${failed.length > 3 ? "…" : ""}`);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit {assets.length} {assets.length === 1 ? "asset" : "assets"}</DialogTitle>
          <DialogDescription>Only the fields you change are applied. Everything else stays as it is.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="bulk-event">Event</Label>
            <Combobox id="bulk-event" value={form.eventName} onChange={set("eventName")} options={(events.data ?? []).map((e) => e.name)} allowCreate clearLabel="Leave unchanged" placeholder="Leave unchanged" searchPlaceholder="Search events or type a new name" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-add">Add tags</Label>
            <TagPicker id="bulk-add" groups={groups} meanings={meanings} value={form.addTags} onChange={set("addTags")} placeholder="Leave as is" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-remove">Remove tags</Label>
            <TagPicker id="bulk-remove" groups={groups} meanings={meanings} value={form.removeTags} onChange={set("removeTags")} placeholder="Leave as is" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="bulk-source">Shot on</Label>
              <OptionSelect id="bulk-source" value={form.source} onChange={set("source")} noneLabel="Leave as is" options={[{ value: "iphone", label: "iPhone" }, { value: "pro_camera", label: "Pro camera" }, { value: "unknown", label: "Not set" }]} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bulk-section">Finished video</Label>
              <OptionSelect id="bulk-section" value={form.section} onChange={set("section")} noneLabel="Leave as is" options={[{ value: "finished_edits", label: "Yes" }, { value: "events", label: "No" }]} />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void apply()} disabled={busy || !bulkTouched(form)}>
            {busy ? `Saving ${progress} of ${assets.length}…` : "Apply"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
