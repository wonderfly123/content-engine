"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { BulkProgress, BulkTarget } from "./send-batches";

interface Props {
  /** Loaded comments with a draft ready to send. */
  loadedIds: string[];
  /** The ticked ones among them. */
  selectedIds: string[];
  onSelectAll: (on: boolean) => void;
  /** All the brand's drafted replies, loaded or not, and when they were counted. */
  ready: number;
  asOf: string;
  sending: boolean;
  progress: BulkProgress | null;
  result: string | null;
  onSend: (target: BulkTarget) => void;
}

const replies = (n: number) => (n === 1 ? "1 reply" : `${n} replies`);

/** Select all, Send selected and Send all, each confirmed before anything is posted. */
export function BulkBar({ loadedIds, selectedIds, onSelectAll, ready, asOf, sending, progress, result, onSend }: Props) {
  // What the open confirm would send; null while it is closed.
  const [confirm, setConfirm] = useState<BulkTarget | null>(null);
  const count = confirm ? ("ids" in confirm ? confirm.ids.length : confirm.total) : 0;
  const all = loadedIds.length > 0 && selectedIds.length === loadedIds.length;
  const status = sending
    ? progress?.done
      ? `Sending ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`
      : `Sending ${replies(progress?.total ?? 0)}…`
    : result;

  return (
    <div className="flex flex-col gap-2">
      {ready > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="mr-auto flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-primary"
              checked={all}
              ref={(el) => {
                if (el) el.indeterminate = !all && selectedIds.length > 0;
              }}
              disabled={sending || !loadedIds.length}
              onChange={(e) => onSelectAll(e.target.checked)}
            />
            Select all
          </label>
          <Button size="sm" variant="outline" disabled={sending || !selectedIds.length} onClick={() => setConfirm({ ids: selectedIds })}>
            Send selected ({selectedIds.length})
          </Button>
          <Button size="sm" disabled={sending} onClick={() => setConfirm({ all: true, until: asOf, total: ready })}>
            Send all ({ready})
          </Button>
        </div>
      )}
      {status && (
        <p role="status" className="text-sm text-muted-foreground">
          {status}
        </p>
      )}

      <Dialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send {replies(count)}?</DialogTitle>
            <DialogDescription>
              {replies(count)} will be posted publicly on Instagram, as written.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (confirm) onSend(confirm);
                setConfirm(null);
              }}
            >
              Send {replies(count)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
