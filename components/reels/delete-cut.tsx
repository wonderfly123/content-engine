"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { cutIds, send } from "./shared";

/** Delete cut, with a confirm step. Takes the cut out of review; the file itself is kept. */
export function DeleteCut({ cut, onDone, disabled }: { cut: ReelCutView; onDone: () => void; disabled?: boolean }) {
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation({
    mutationFn: () => send("/api/reels", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cutIds(cut)) }),
    onSuccess: () => { toast.success("Deleted"); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  if (confirm) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 p-2">
        <p className="min-w-0 flex-1 text-sm">Delete this? It leaves review; {cut.localOrigin ? "the file stays on the drive" : "the file is kept"}.</p>
        <Button size="sm" variant="destructive" onClick={() => remove.mutate()} disabled={remove.isPending}>{remove.isPending ? "Deleting…" : "Delete"}</Button>
        <Button size="sm" variant="outline" onClick={() => setConfirm(false)} disabled={remove.isPending}>Keep</Button>
      </div>
    );
  }
  return (
    <Button variant="ghost" className="w-fit self-end text-destructive hover:text-destructive" onClick={() => setConfirm(true)} disabled={disabled}>
      <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />Delete
    </Button>
  );
}
