"use client";

import { useRef, useState, type DragEvent } from "react";
import { ImagePlus, Library, Loader2, Replace, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { isPictureStory } from "@/lib/reels/slide-frame";
import { slideAspect } from "./picture-logic";
import { SlideLibraryPicker } from "./slide-library-picker";
import { SlidePictureFramer } from "./slide-picture-framer";
import type { PictureTarget, SlidePictures } from "./use-slide-pictures";

export const PICTURE_ACCEPT = "image/jpeg,image/png,image/heic,image/heif,image/webp,.heic,.heif";
const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

/**
 * The Pictures section of Review and edit for a carousel or single picture post: add pictures (drop them here, pick
 * files, or pick from the library), and replace or remove the slide on show. Each new picture gets a framing step first.
 * While pictures are being made the section says so; a failure shows its plain sentence.
 */
export function SlidePicturesPanel({ cut, pics, file, index, disabled }: { cut: ReelCutView; pics: SlidePictures; file: string; index: number; disabled: boolean }) {
  const addInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const [library, setLibrary] = useState<PictureTarget | null>(null);
  const [over, setOver] = useState(false);
  const off = disabled || !pics.enabled;
  const busy = (cut.preparing?.length ?? 0) + pics.sending.length;
  const replacing = (cut.preparing ?? []).some((p) => p.action === "replace" && p.file === file) || pics.sending.some((s) => s.target.action === "replace" && s.target.file === file);
  const story = isPictureStory(cut);
  const visible = cut.slides.filter((f) => !pics.hidden.includes(f)).length;
  const framingSlide = pics.framing?.target.action === "replace" ? cut.slides.indexOf(pics.framing.target.file) + 1 : null;

  const onDrop = (e: DragEvent<HTMLElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setOver(false);
    if (!off) pics.addFiles(Array.from(e.dataTransfer.files));
  };

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Pictures</h3>
      {story ? <p className="text-xs text-muted-foreground">A photo Story is one picture. You can replace it.</p> : <div
        onDragOver={(e) => { if (hasFiles(e) && !off) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setOver(true); } }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={`flex flex-wrap items-center gap-2 rounded-md border border-dashed p-2 ${over ? "border-primary bg-primary/5" : ""}`}
      >
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">{pics.room > 0 ? "Drop pictures here to add them at the end." : "This carousel has 10 pictures, the most there can be."}</p>
        <Button type="button" variant="outline" size="sm" className="min-h-9" onClick={() => addInput.current?.click()} disabled={off || pics.room <= 0}>
          <ImagePlus className="mr-1.5 h-4 w-4" aria-hidden="true" />Add pictures
        </Button>
        <Button type="button" variant="outline" size="sm" className="min-h-9" onClick={() => setLibrary({ action: "add" })} disabled={off || pics.room <= 0}>
          <Library className="mr-1.5 h-4 w-4" aria-hidden="true" />From library
        </Button>
      </div>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" className="min-h-9" onClick={() => replaceInput.current?.click()} disabled={off || replacing}>
          <Replace className="mr-1.5 h-4 w-4" aria-hidden="true" />Replace slide {index + 1}
        </Button>
        <Button type="button" variant="ghost" size="sm" className="min-h-9" onClick={() => setLibrary({ action: "replace", file })} disabled={off || replacing}>
          Replace from library
        </Button>
        {!story && <Button type="button" variant="ghost" size="sm" className="min-h-9 text-destructive hover:text-destructive" onClick={() => pics.remove(file)} disabled={off || replacing || visible <= 1}>
          <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />Remove slide {index + 1}
        </Button>}
      </div>
      {busy > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{busy === 1 ? "Getting a new picture ready…" : `Getting ${busy} new pictures ready…`}
        </p>
      )}
      {cut.prepareError && busy === 0 && <p className="text-xs text-destructive" role="alert">{cut.prepareError}</p>}

      <input ref={addInput} type="file" accept={PICTURE_ACCEPT} multiple hidden onChange={(e) => { pics.addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      <input ref={replaceInput} type="file" accept={PICTURE_ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) pics.replaceWithFile(file, f); e.target.value = ""; }} />
      <SlideLibraryPicker
        open={library !== null}
        title={library?.action === "replace" ? `A new picture for slide ${index + 1}` : "Add a picture from the library"}
        onClose={() => setLibrary(null)}
        onPick={(picture) => { if (library) pics.pickAsset(picture, library); setLibrary(null); }}
      />
      <SlidePictureFramer item={pics.framing} aspect={slideAspect(cut)} slideNumber={framingSlide} onConfirm={pics.confirm} onCancel={pics.cancel} />
    </section>
  );
}
