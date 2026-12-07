"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VIEWER_READ_ONLY } from "@/lib/auth/roles";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { useCan } from "@/lib/stores/brand-store";
import { CAPTION_MAX, CaptionField, useCaptionDraft } from "./caption-step";
import { RequestedChanges } from "./clip-notes";
import { pictureAcceptForm } from "./picture-logic";
import { SlideViewer } from "./slide-viewer";
import { useSlideReorder } from "./use-slide-reorder";
import { Split, cutIds, patch, send } from "./shared";

/**
 * The first review of a carousel or single picture: look through the pictures, check the caption, then accept or
 * send it back. No trim, clips, voice-over or opening text; Accept sends only the cut's ref and goes straight to Final review.
 */
export function PictureReview({ cut, onDone }: { cut: ReelCutView; onDone: () => void }) {
  const caption = useCaptionDraft(cut);
  // A Viewer looks at the pictures: no caption edits, accepting, notes or deleting (the server refuses them either way).
  const canEdit = useCan("edit");
  const reorder = useSlideReorder(cut);
  const [note, setNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const accept = useMutation({
    mutationFn: async () => {
      await caption.save();
      return send("/api/reels/accept", { method: "POST", body: pictureAcceptForm(cut) });
    },
    onSuccess: () => { toast.success("Accepted. You'll see it again in Final review."); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const sendBack = useMutation({
    mutationFn: async () => {
      await caption.save();
      return patch(cut, { action: "request_changes", note });
    },
    onSuccess: () => { toast.success(cut.changesRequested ? "Added to the notes for the editor" : "Sent back with your note"); setNote(""); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: () => send("/api/reels", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cutIds(cut)) }),
    onSuccess: () => { toast.success("Cut deleted"); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const busy = accept.isPending || sendBack.isPending || remove.isPending;
  const blocked = caption.over ? `The caption is over ${CAPTION_MAX} characters. Shorten it to accept.` : null;

  return (
    <Split video={<SlideViewer cut={cut} onReorder={reorder} />}>
      <RequestedChanges cut={cut} />
      {!canEdit ? <p className="text-sm text-muted-foreground">{VIEWER_READ_ONLY}</p> : <>
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold"><span className="mr-2 text-muted-foreground">1</span>Caption</h3>
        <CaptionField draft={caption} disabled={busy} />
      </section>
      <Button className="min-h-10" onClick={() => accept.mutate()} disabled={busy || blocked !== null}>
        <Check className="mr-2 h-4 w-4" aria-hidden="true" />{accept.isPending ? "Saving…" : "Accept"}
      </Button>
      {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}
      <section className="flex flex-col gap-2 border-t pt-3">
        <h3 className="text-sm font-semibold">{cut.localOrigin ? "Or send it back to the editor" : "Or send it back to whoever made it"}</h3>
        <div className="flex gap-2">
          <Input placeholder="Say what should change" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Overall note" className="min-h-10" />
          <Button variant="outline" className="min-h-10" onClick={() => sendBack.mutate()} disabled={busy || !note.trim()}>Send back</Button>
        </div>
      </section>
      {confirmDelete ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 p-2">
          <p className="min-w-0 flex-1 text-sm">Delete this cut? It leaves review; the pictures are kept.</p>
          <Button size="sm" variant="destructive" onClick={() => remove.mutate()} disabled={busy}>{remove.isPending ? "Deleting…" : "Delete"}</Button>
          <Button size="sm" variant="outline" onClick={() => setConfirmDelete(false)} disabled={busy}>Keep</Button>
        </div>
      ) : (
        <Button variant="ghost" className="min-h-10 w-fit self-end text-destructive hover:text-destructive" onClick={() => setConfirmDelete(true)} disabled={busy}>
          <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />Delete cut
        </Button>
      )}
      </>}
    </Split>
  );
}
