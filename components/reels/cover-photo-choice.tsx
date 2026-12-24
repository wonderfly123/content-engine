"use client";

import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ImageIcon, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { uploadLibraryImage } from "@/lib/assets/upload-image";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { useBrandStore } from "@/lib/stores/brand-store";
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
 * button says "Change photo". Going back to a frame is the picker's own "Use current frame".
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
      <SlideLibraryPicker open={open} title="Pick a cover photo" onClose={() => setOpen(false)} onPick={(p) => { setOpen(false); save.mutate(p.id); }} />
    </>
  );
}
