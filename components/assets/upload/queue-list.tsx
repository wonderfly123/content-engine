"use client";

import { CheckCircle2, Loader2, RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { filePercent, type QueueEntry } from "@/lib/assets/upload-queue";
import { formatBytes } from "@/lib/media/rules";
import { HoverTip } from "@/components/ui/hover-tip";

export interface QueueItem extends QueueEntry {
  name: string;
  error?: string;
  tagError?: string;
}

interface Props {
  items: readonly QueueItem[];
  onRetry: (id: string) => void;
  onCancel: (id: string) => void;
  onRemove: (id: string) => void;
  /** Held files: leave this one out / upload it although the library has it (or it was deleted before). */
  onSkip?: (id: string) => void;
  onUploadAnyway?: (id: string) => void;
}

const doneText = (t: QueueEntry["tagging"]): string =>
  t === "pending" ? "Added, tagging…" : t === "done" ? "Added, tagged" : t === "failed" ? "Added, needs review" : t === "slow" ? "Added, tagging takes longer" : "Added";

/** One row per file: size, progress, status, and retry / cancel / remove. */
export function QueueList({ items, onRetry, onCancel, onRemove, onSkip, onUploadAnyway }: Props) {
  return (
    <ul className="space-y-1 text-sm">
      {items.map((item) => (
        <li key={item.id} className="rounded border px-3 py-2">
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate">
              {item.name} <span className="text-xs text-muted-foreground">{formatBytes(item.size)}</span>
            </span>
            <span className="flex shrink-0 items-center gap-2 text-xs">
              {item.status === "staged" && (
                <>
                  <span className="text-muted-foreground">Ready</span>
                  <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${item.name}`} onClick={() => onRemove(item.id)}>
                    <X className="h-3 w-3" />
                  </Button>
                </>
              )}
              {item.status === "queued" && <span className="text-muted-foreground">Waiting</span>}
              {item.status === "checking" && (
                <span className="flex items-center gap-1 text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Checking…
                </span>
              )}
              {item.status === "held" && (
                <>
                  <HoverTip content={item.notice?.kind === "in_library" ? item.notice.title : undefined}><span className="text-amber-600">
                    {item.notice?.kind === "deleted_before" ? "You deleted this file before" : "Already in the library"}
                  </span></HoverTip>
                  {item.notice?.kind === "in_library" && (
                    <a href={`/assets/${item.notice.assetId}`} target="_blank" rel="noreferrer" className="text-muted-foreground underline hover:text-foreground">
                      See it
                    </a>
                  )}
                  <Button type="button" size="sm" aria-label={`Skip ${item.name}`} onClick={() => onSkip?.(item.id)}>
                    Skip
                  </Button>
                  <Button type="button" size="sm" variant="outline" aria-label={`Upload ${item.name} anyway`} onClick={() => onUploadAnyway?.(item.id)}>
                    Upload anyway
                  </Button>
                </>
              )}
              {item.status === "skipped" && <span className="text-muted-foreground">{item.notice?.kind === "deleted_before" ? "Skipped, you deleted it before" : "Skipped, already in the library"}</span>}
              {item.status === "uploading" && (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" /> {filePercent(item)}%
                  <Button type="button" size="sm" variant="ghost" aria-label={`Cancel ${item.name}`} onClick={() => onCancel(item.id)}>
                    <X className="h-3 w-3" />
                  </Button>
                </>
              )}
              {item.status === "done" && (
                <HoverTip content={item.tagging === "slow" ? "Tagging is taking longer than usual; it will show in the grid when it finishes." : item.tagError}><span className={item.tagging === "failed" ? "flex items-center gap-1 text-amber-600" : "flex items-center gap-1 text-green-600"}>
                  <CheckCircle2 className="h-3 w-3" /> {doneText(item.tagging)}
                </span></HoverTip>
              )}
              {item.status === "error" && (
                <>
                  <HoverTip content={item.error}><span className="text-destructive">
                    Failed: {item.error}
                  </span></HoverTip>
                  <Button type="button" size="sm" variant="outline" onClick={() => onRetry(item.id)}>
                    <RotateCw className="h-3 w-3" /> Retry
                  </Button>
                </>
              )}
            </span>
          </div>
          {item.status === "uploading" && (
            <div className="mt-1.5 h-1 overflow-hidden rounded bg-muted" role="progressbar" aria-valuenow={filePercent(item)} aria-valuemin={0} aria-valuemax={100} aria-label={`Uploading ${item.name}`}>
              <div className="h-full bg-primary transition-[width]" style={{ width: `${filePercent(item)}%` }} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
