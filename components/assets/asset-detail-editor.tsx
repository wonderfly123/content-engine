"use client";

import { isPostedAsset } from "@/lib/assets/posted";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ATTRIBUTE_KEYS, attributeValue, type AttributeKey } from "@/lib/assets/attributes";
import { joinTags, splitTags } from "@/lib/assets/detail-tags";
import type { AssetRow } from "./asset-card";
import { useAssetEvents } from "./event-types";
import { PurgeDialog } from "./purge-dialog";
import { AssetShotFields, type ShotValues } from "./asset-shot-fields";
import { AssetTagFields } from "./asset-tag-fields";
import { useVocabulary } from "./use-vocabulary";
import { useCan, useIsBrandAdmin } from "@/lib/stores/brand-store";

interface Props {
  asset: AssetRow;
  onSaved: (asset: AssetRow) => void;
}

/** The dropdowns' values; a stored value that is no longer a choice (camera "timelapse", now a tag only) shows as its replacement. */
const shotOf = (asset: AssetRow): ShotValues =>
  Object.fromEntries(ATTRIBUTE_KEYS.map((k) => [k, attributeValue(k, asset.aiJson?.[k]) ?? ""])) as ShotValues;
/** The values as stored: compared with the dropdowns so a legacy value counts as changed and the next save writes the valid one. */
const storedShotOf = (asset: AssetRow): ShotValues => Object.fromEntries(ATTRIBUTE_KEYS.map((k) => [k, asset.aiJson?.[k] ?? ""])) as ShotValues;
const shotOnOf = (asset: AssetRow): string => (asset.captureSource === "iphone" || asset.captureSource === "pro_camera" ? asset.captureSource : "");

/** Title, description, tags, how it was shot and event. Sends only what changed to PATCH /api/assets/[id]. */
export function AssetDetailEditor({ asset, onSaved }: Props) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  // Deleting files for good is a brand admin's (the server refuses editors either way).
  const canDelete = useIsBrandAdmin(asset.brandId);
  // A Viewer sees the fields but cannot change them (the server refuses it either way).
  const canEdit = useCan("edit", asset.brandId);
  const [label, setLabel] = useState(asset.label ?? "");
  const [description, setDescription] = useState(asset.description ?? "");
  const vocabulary = useVocabulary(asset.brandId);
  const terms = useMemo(() => new Set(Object.values(vocabulary.groups).flat()), [vocabulary.groups]);
  // The event's name and month and the shot dropdowns' tags are not chips: they stay as they are and go back first and last when saving.
  const split = useMemo(() => splitTags(asset.tags ?? [], { name: asset.eventName, month: asset.eventMonth }, asset.aiJson, terms), [asset.tags, asset.eventName, asset.eventMonth, asset.aiJson, terms]);
  // Null until the person changes them, so the lists follow the tag list when it finishes loading.
  const [pickedEdit, setPickedEdit] = useState<string[] | null>(null);
  const [otherEdit, setOtherEdit] = useState<string[] | null>(null);
  const picked = pickedEdit ?? split.picked;
  const other = otherEdit ?? split.other;
  const [shot, setShot] = useState<ShotValues>(shotOf(asset));
  const [shotOn, setShotOn] = useState(shotOnOf(asset));
  const [eventName, setEventName] = useState(asset.eventName ?? "");
  const events = useAssetEvents(asset.brandId);
  const [saving, setSaving] = useState(false);

  function changes(): Record<string, unknown> {
    const c: Record<string, unknown> = {};
    if (label !== (asset.label ?? "")) c.label = label;
    if (description !== (asset.description ?? "")) c.description = description.trim() === "" ? null : description;
    if (picked.join("\n") !== split.picked.join("\n") || other.join("\n") !== split.other.join("\n")) c.tags = joinTags({ ...split, picked, other });
    const before = storedShotOf(asset);
    for (const k of ATTRIBUTE_KEYS) if (shot[k] !== before[k]) c[k] = shot[k] === "" ? null : shot[k];
    if (shotOn !== shotOnOf(asset)) c.captureSource = shotOn === "" ? "unknown" : shotOn;
    if (eventName.trim() !== (asset.eventName ?? "")) c.eventName = eventName.trim() === "" ? null : eventName.trim();
    return c;
  }

  const typed = eventName.trim().toLowerCase();
  const newEvent = typed !== "" && typed !== (asset.eventName ?? "").toLowerCase() && events.data != null && !events.data.some((e) => e.name.toLowerCase() === typed);
  const dirty = Object.keys(changes()).length > 0;

  async function save() {
    const body = changes();
    if (Object.keys(body).length === 0) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/assets/${asset.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error();
      const d = (await res.json()) as { asset: AssetRow };
      onSaved({ ...asset, ...d.asset, usageCount: asset.usageCount });
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
      toast.success("Saved");
    } catch {
      toast.error("Save failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={!canEdit} className="m-0 min-w-0 space-y-4 border-0 p-0">
      <div className="space-y-1.5">
        <Label htmlFor="asset-title">Title</Label>
        <Input id="asset-title" value={label} maxLength={256} onChange={(e) => setLabel(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="asset-description">Description</Label>
        <Textarea id="asset-description" rows={5} value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} placeholder="What the photo or clip shows" />
      </div>

      <AssetTagFields groups={vocabulary.groups} meanings={vocabulary.meanings} picked={picked} onPickedChange={setPickedEdit} other={other} onRemoveOther={(t) => setOtherEdit(other.filter((x) => x !== t))} />

      {asset.kind !== "logo" && asset.kind !== "graphic" && asset.section !== "finished_edits" && !isPostedAsset(asset) && (
        <AssetShotFields idPrefix="asset" kind={asset.kind} values={shot} onChange={(k: AttributeKey, v) => setShot((cur) => ({ ...cur, [k]: v }))} shotOn={shotOn} onShotOnChange={setShotOn} />
      )}

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor="asset-event">Event</Label>
          {asset.eventId && (
            <Link href={`/assets/events?edit=${asset.eventId}`} className="text-xs text-muted-foreground hover:text-foreground hover:underline">
              Edit event
            </Link>
          )}
        </div>
        <Combobox
          id="asset-event"
          value={eventName}
          onChange={setEventName}
          options={(events.data ?? []).map((e) => e.name)}
          allowCreate
          clearLabel="No event"
          placeholder="Pick an event or create one"
          searchPlaceholder="Search events or type a new name"
        />
        {newEvent && <p className="text-xs text-muted-foreground">No event has this name yet, so saving creates it.</p>}
        {eventName.trim() === "" && asset.eventName && <p className="text-xs text-muted-foreground">Saving takes this asset out of its event.</p>}
      </div>
      </fieldset>

      {canEdit && <div className="flex items-center gap-2">
        <Button type="submit" disabled={saving || !dirty}>
          {saving ? "Saving…" : "Save"}
        </Button>
        {dirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
        {canDelete && (
          <Button type="button" variant="outline" disabled={saving} onClick={() => setDeleting(true)} className="ml-auto text-destructive hover:text-destructive">
            <Trash2 className="mr-1.5 h-4 w-4" aria-hidden /> Delete
          </Button>
        )}
      </div>}
      {deleting && <PurgeDialog brandId={asset.brandId} assetIds={[asset.id]} onClose={() => setDeleting(false)} onStarted={() => router.push("/assets")} />}
    </form>
  );
}
