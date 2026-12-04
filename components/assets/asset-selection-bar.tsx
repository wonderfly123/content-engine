"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Heart, HeartOff, Loader2, Pencil, Trash2, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AssetRow } from "./asset-card";
import { BulkEditDialog } from "./bulk-edit-dialog";
import { patchAsset, patchCachedAssets } from "./asset-cache";
import { PurgeDialog } from "./purge-dialog";
import { TagPersonDialog } from "./tag-person-dialog";
import { BULK_CONCURRENCY, runLimited } from "./selection";
import { useIsBrandOwner } from "@/lib/stores/brand-store";

interface Props {
  brandId: string;
  assets: AssetRow[];
  onClear: () => void;
}

/** Sticky bar for the selected assets: pick or unpick them, edit them in bulk, tag a person on them, clear. */
export function AssetSelectionBar({ brandId, assets, onClear }: Props) {
  const queryClient = useQueryClient();
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [tagging, setTagging] = useState(false);
  // Deleting files for good is the workspace owner's (the server refuses staff either way).
  const canDelete = useIsBrandOwner(brandId);
  const allPicked = assets.length > 0 && assets.every((a) => a.pickedAt);

  async function setPicked(next: boolean) {
    setPicking(true);
    const ids = new Set(assets.map((a) => a.id));
    const before = new Map(assets.map((a) => [a.id, a.pickedAt ?? null]));
    const stamp = new Date().toISOString();
    patchCachedAssets(queryClient, ids, { pickedAt: next ? stamp : null });
    const results = await runLimited(assets, BULK_CONCURRENCY, (a) => patchAsset(a.id, { picked: next }));
    const failed = new Set(results.filter((r) => !r.ok).map((r) => r.item.id));
    if (failed.size > 0) patchCachedAssets(queryClient, failed, (a) => ({ pickedAt: before.get(a.id) ?? null }));
    void queryClient.invalidateQueries({ queryKey: ["assets", "facets"] });
    setPicking(false);
    const done = assets.length - failed.size;
    if (failed.size === 0) toast.success(`${next ? "Added" : "Removed"} ${done} ${done === 1 ? "pick" : "picks"}`);
    else toast.error(`${done} saved, ${failed.size} failed and were put back.`);
  }

  const busy = picking;
  return (
    <div role="region" aria-label="Selected assets" className="sticky bottom-4 z-20 mx-auto w-full max-w-4xl rounded-xl border bg-background/95 p-3 shadow-lg backdrop-blur">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 text-sm font-medium tabular-nums" aria-live="polite">
          {assets.length} selected
        </span>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void setPicked(!allPicked)}>
          {picking ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : allPicked ? <HeartOff className="mr-1.5 h-4 w-4" aria-hidden /> : <Heart className="mr-1.5 h-4 w-4" aria-hidden />}
          {allPicked ? "Remove from picks" : "Add to my picks"}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}>
          <Pencil className="mr-1.5 h-4 w-4" aria-hidden /> Edit
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setTagging(true)}>
          <UserPlus className="mr-1.5 h-4 w-4" aria-hidden /> Tag person
        </Button>
        {canDelete && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDeleting(true)} className="text-destructive hover:text-destructive">
            <Trash2 className="mr-1.5 h-4 w-4" aria-hidden /> Delete
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClear} className="ml-auto">
          <X className="mr-1 h-4 w-4" aria-hidden /> Clear
        </Button>
      </div>
      {deleting && <PurgeDialog brandId={brandId} assetIds={assets.map((a) => a.id)} onClose={() => setDeleting(false)} onStarted={onClear} />}
      {tagging && <TagPersonDialog brandId={brandId} assetIds={assets.map((a) => a.id)} onClose={() => setTagging(false)} onDone={onClear} />}
      {editing && <BulkEditDialog assets={assets} brandId={brandId} onClose={() => setEditing(false)} onDone={onClear} />}
    </div>
  );
}
