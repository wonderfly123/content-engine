"use client";

import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ImageIcon, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { uploadLibraryImage } from "@/lib/assets/upload-image";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { useBrandStore } from "@/lib/stores/brand-store";
import { coverPhotoUrl } from "./picture-logic";
import { patch } from "./shared";
import { SlideLibraryPicker } from "./slide-library-picker";
import { pictureProblem } from "./slide-picture-logic";
import { PICTURE_ACCEPT } from "./slide-pictures-panel";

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

/**
 * The ways to make a library photo the cover: pick one, or upload a picture from the computer (it goes into the
 * library first). Either is saved as the cover straight away. With `chosen` (a photo is already the cover) the first
 * button says "Change photo" and "Use a frame instead" is offered too.
 */
export function CoverPhotoButtons({ cut, onChange, disabled, chosen }: { cut: ReelCutView; onChange: (id: string | null) => void; disabled?: boolean; chosen?: boolean }) {
  const [open, setOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const brandId = useBrandStore((s) => s.active?.id ?? null);
  const qc = useQueryClient();
  const save = useSaveCoverPhoto(cut, onChange);
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const id = await uploadLibraryImage(brandId!, file);
      void qc.invalidateQueries({ queryKey: ["assets"] });
      return id;
    },
    // A refusal to make it the cover is toasted by the save itself; the picture stays in the library.
    onSuccess: (id) => save.mutateAsync(id).catch(() => undefined),
    onError: (e) => toast.error((e as Error).message),
  });
  const busy = disabled || save.isPending || upload.isPending;
  const pick = (file: File) => {
    const problem = pictureProblem(file);
    if (problem) toast.error(problem);
    else upload.mutate(file);
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={busy}>
        {!chosen && <ImageIcon className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />}
        {chosen ? "Change photo" : save.isPending && !upload.isPending ? "Saving…" : "Use a photo"}
      </Button>
      <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()} disabled={busy || !brandId}>
        <Upload className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />{upload.isPending ? "Uploading…" : "Upload a picture"}
      </Button>
      <input ref={fileInput} type="file" accept={PICTURE_ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) pick(f); e.target.value = ""; }} />
      {chosen && (
        <Button size="sm" variant="ghost" onClick={() => save.mutate(null)} disabled={busy}>{save.isPending && !upload.isPending ? "Saving…" : "Use a frame instead"}</Button>
      )}
      <SlideLibraryPicker open={open} title="Pick a cover photo" onClose={() => setOpen(false)} onPick={(p) => { setOpen(false); save.mutate(p.id); }} />
    </>
  );
}

/** The cover when it is a library photo: the photo, a line saying so, and the ways to change it or go back to a frame. */
export function CoverPhotoChosen({ cut, photoId, onChange, disabled }: { cut: ReelCutView; photoId: string; onChange: (id: string | null) => void; disabled?: boolean }) {
  const src = coverPhotoUrl({ ref: cut.ref, coverAssetId: photoId });
  return (
    <div className="flex items-center gap-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {src && <img key={photoId} src={src} alt="Chosen cover photo" className="aspect-[9/16] w-16 shrink-0 rounded-md bg-black object-cover" />}
      <div className="flex flex-1 flex-col gap-2">
        <p className="text-xs text-muted-foreground">Cover confirmed: a photo from the library. Instagram shows it on the grid and the Reels tab.</p>
        <div className="flex flex-wrap gap-2">
          <CoverPhotoButtons cut={cut} onChange={onChange} disabled={disabled} chosen />
        </div>
      </div>
    </div>
  );
}
