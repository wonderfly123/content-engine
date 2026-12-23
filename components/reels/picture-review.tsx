"use client";

import { useCallback, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VIEWER_READ_ONLY } from "@/lib/auth/roles";
import { isPictureStory } from "@/lib/reels/slide-frame";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { useCan } from "@/lib/stores/brand-store";
import { CAPTION_MAX, CaptionField, useCaptionDraft } from "./caption-step";
import { RequestedChanges } from "./clip-notes";
import { DownloadPictures } from "./download-cut";
import { clearAccepting, markAccepting } from "@/lib/reels/pending-accepts";
import { pictureAcceptForm } from "./picture-logic";
import { SlidePicturesPanel } from "./slide-pictures-panel";
import { SlideFramePanel } from "./slide-frame-panel";
import { SlideTextOverlay, SlideTextPanel } from "./slide-text-panel";
import { SlideViewer } from "./slide-viewer";
import { useTextBoxSelection } from "./text-box";
import { useSlidePictures } from "./use-slide-pictures";
import { useSlideFrame } from "./use-slide-frame";
import { useSlideText } from "./use-slide-text";
import { useSlideReorder } from "./use-slide-reorder";
import { Split, cutIds, patch, send } from "./shared";

/**
 * The first review of a carousel or single picture: look through the pictures, add, replace or remove them, set the
 * text on each one, check the caption, then accept or send it back. The slides show clean with their text as a box over them, as for a video's
 * opening text. No trim, clips or voice-over. Accept sends only the cut's ref: with text on the pictures it starts a
 * cloud render that puts the text on copies of them, and the cut moves to Final review when that is done; without, it
 * moves at once.
 */
export function PictureReview({ cut, onDone, onSentBack }: { cut: ReelCutView; onDone: () => void | Promise<void>; onSentBack?: () => void }) {
  const qc = useQueryClient();
  const caption = useCaptionDraft(cut);
  // A Viewer looks at the pictures: no caption edits, accepting, notes or deleting (the server refuses them either way).
  const canEdit = useCan("edit");
  const reorder = useSlideReorder(cut);
  const pictures = useSlidePictures(cut);
  const [note, setNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const text = useSlideText(cut);
  const frame = useSlideFrame(cut);
  const boxes = useTextBoxSelection();
  const [current, setCurrent] = useState(cut.slides[0] ?? "");
  const onCurrent = useCallback((file: string) => setCurrent(file), []);
  const rendering = Boolean(cut.rendering);

  const accept = useMutation({
    mutationFn: async () => {
      await caption.save();
      await text.flush();
      await frame.flush();
      await pictures.flush();
      const res = await fetch("/api/reels/accept", { method: "POST", body: pictureAcceptForm(cut) });
      const body = (await res.json().catch(() => ({}))) as { cut?: ReelCutView; error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      return body.cut ?? null;
    },
    // Optimistic, as for a video: the cut leaves Review and edit the moment Accept is pressed; on failure it comes back.
    onMutate: () => markAccepting(cut.ref),
    onSuccess: (saved) => {
      toast.success(saved?.rendering ? "Accepted. The text and zoom are going on your pictures. The cut moves to Final review when they are ready." : "Accepted. You'll see it again in Final review.");
    },
    onError: (e) => toast.error(`${cut.title} was not accepted: ${(e as Error).message} It is back in Review and edit.`),
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: ["reels"] });
      await onDone();
      clearAccepting(cut.ref);
    },
  });
  const sendBack = useMutation({
    mutationFn: async () => {
      await caption.save();
      return patch(cut, { action: "request_changes", note });
    },
    onSuccess: () => { toast.success(cut.changesRequested ? "Added to the notes for the editor" : "Sent back with your note"); setNote(""); onSentBack?.(); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: () => send("/api/reels", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cutIds(cut)) }),
    onSuccess: () => { toast.success("Cut deleted"); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const busy = accept.isPending || sendBack.isPending || remove.isPending || rendering;
  const adding = (cut.preparing?.length ?? 0) + pictures.sending.length > 0;
  const index = Math.max(cut.slides.indexOf(current), 0);
  const file = cut.slides[index] ?? current;
  const blocked = caption.over && !isPictureStory(cut) ? `The caption is over ${CAPTION_MAX} characters. Shorten it to accept.` : adding ? "New pictures are still being added. Accept when they are ready." : null;

  return (
    <Split video={<><SlideViewer cut={cut} onReorder={rendering ? undefined : reorder} clean onCurrent={onCurrent} pictures={pictures} frame={frame} frameLocked={!canEdit || busy}
      overlay={(f) => <SlideTextOverlay cut={cut} file={f} draft={text} box={boxes} disabled={!canEdit || busy} />} /><DownloadPictures cut={cut} /></>}>
      <RequestedChanges cut={cut} />
      {rendering && <p className="text-sm text-muted-foreground" role="status">Putting the text and zoom on your pictures…</p>}
      {cut.renderError && !rendering && <p className="text-sm text-destructive" role="alert">{cut.renderError}</p>}
      {!canEdit ? <p className="text-sm text-muted-foreground">{VIEWER_READ_ONLY}</p> : <>
      {file && <SlidePicturesPanel cut={cut} pics={pictures} file={file} index={index} disabled={busy} />}
      {file && <SlideFramePanel cut={cut} file={file} index={index} draft={frame} disabled={busy} />}
      {file && <SlideTextPanel cut={cut} file={file} index={index} draft={text} disabled={busy} />}
      {isPictureStory(cut) ? <p className="text-xs text-muted-foreground">A photo Story. A Story has no caption or collaborators. You can mention people in Final review.</p> : <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">Caption</h3>
        <CaptionField draft={caption} disabled={busy} />
      </section>}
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
