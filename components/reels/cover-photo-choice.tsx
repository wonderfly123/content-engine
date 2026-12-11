"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ImageIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { coverPhotoUrl } from "./picture-logic";
import { patch } from "./shared";
import { SlideLibraryPicker } from "./slide-library-picker";

/** Saves the cut's cover photo (an asset id) or, with null, goes back to the frame cover. Resolves to what was saved. */
function useSaveCoverPhoto(cut: ReelCutView, onSaved: (id: string | null) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string | null) => patch(cut, { action: "save_cover_photo", coverAssetId: id }).then(() => id),
    onSuccess: (id) => {
      onSaved(id);
      toast.success(id ? "Cover photo set" : "Back to a frame from the video");
      void qc.invalidateQueries({ queryKey: ["reels"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
}

/** "Use a photo": opens the brand's library pictures; picking one saves it as the cover straight away (a confirmed cover). */
export function UsePhotoButton({ cut, onChange, disabled }: { cut: ReelCutView; onChange: (id: string | null) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const save = useSaveCoverPhoto(cut, onChange);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={disabled || save.isPending}>
        <ImageIcon className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />{save.isPending ? "Saving…" : "Use a photo"}
      </Button>
      <SlideLibraryPicker open={open} title="Pick a cover photo" onClose={() => setOpen(false)} onPick={(p) => { setOpen(false); save.mutate(p.id); }} />
    </>
  );
}

/** The cover when it is a library photo: the photo, a line saying so, and the ways to change it or go back to a frame. */
export function CoverPhotoChosen({ cut, photoId, onChange, disabled }: { cut: ReelCutView; photoId: string; onChange: (id: string | null) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const save = useSaveCoverPhoto(cut, onChange);
  const src = coverPhotoUrl({ ref: cut.ref, coverAssetId: photoId });
  const busy = disabled || save.isPending;
  return (
    <div className="flex items-center gap-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {src && <img key={photoId} src={src} alt="Chosen cover photo" className="aspect-[9/16] w-16 shrink-0 rounded-md bg-black object-cover" />}
      <div className="flex flex-1 flex-col gap-2">
        <p className="text-xs text-muted-foreground">Cover confirmed: a photo from the library. Instagram shows it on the grid and the Reels tab.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={busy}>Change photo</Button>
          <Button size="sm" variant="ghost" onClick={() => save.mutate(null)} disabled={busy}>{save.isPending ? "Saving…" : "Use a frame instead"}</Button>
        </div>
      </div>
      <SlideLibraryPicker open={open} title="Pick a cover photo" onClose={() => setOpen(false)} onPick={(p) => { setOpen(false); save.mutate(p.id); }} />
    </div>
  );
}
