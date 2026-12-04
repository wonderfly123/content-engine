"use client";

import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ImagePlus, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { addExtraPersonPhoto, extraPhotosKey, MAX_PERSON_PHOTOS, removeExtraPersonPhoto, useExtraPhotos } from "./people-types";

interface Props {
  personId: string;
  /** Whether the person has a main photo (it counts toward the limit). */
  hasMainPhoto: boolean;
  /** The dialog is saving: nothing here changes meanwhile. */
  disabled?: boolean;
}

/** A person's extra reference photos, each with a remove button, and a way to add another. Changes are saved at once. */
export function PersonPhotosRow({ personId, hasMainPhoto, disabled }: Props) {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const photos = useExtraPhotos(personId);
  const [working, setWorking] = useState<string | null>(null); // "add" or a photo id
  const extras = photos.data ?? [];
  const full = extras.length + (hasMainPhoto ? 1 : 0) >= MAX_PERSON_PHOTOS;

  async function run(key: string, job: () => Promise<void>) {
    setWorking(key);
    try {
      await job();
      await queryClient.invalidateQueries({ queryKey: extraPhotosKey(personId) });
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setWorking(null);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {extras.map((p, i) => (
          <div key={p.id} className="group relative size-12 overflow-hidden rounded-md border bg-muted">
            {p.photoUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- a short-lived storage link, not a static asset
              <img src={p.photoUrl} alt={`Extra photo ${i + 1}`} className="size-full object-cover" />
            )}
            <button
              type="button"
              aria-label={`Remove extra photo ${i + 1}`}
              disabled={disabled || working !== null}
              onClick={() => void run(p.id, () => removeExtraPersonPhoto(personId, p.id))}
              className="absolute right-0.5 top-0.5 flex size-4 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm hover:bg-background disabled:opacity-50"
            >
              {working === p.id ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <X className="size-3" aria-hidden />}
            </button>
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" disabled={disabled || full || working !== null} onClick={() => input.current?.click()}>
          {working === "add" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <ImagePlus className="mr-1.5 h-4 w-4" aria-hidden />}
          Add another photo
        </Button>
        <input
          ref={input}
          type="file"
          accept="image/*,.heic,.heif"
          className="hidden"
          aria-label="Another face photo"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void run("add", () => addExtraPersonPhoto(personId, file));
          }}
        />
      </div>
      <p className="text-xs text-muted-foreground">Add a few photos in different looks and lighting. Matching gets much better with 3 to 5.</p>
      {full && <p className="text-xs text-muted-foreground">That is the most photos for one person. Remove one to add another.</p>}
    </div>
  );
}
