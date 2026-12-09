"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { photoRefusal } from "@/lib/assets/people-rules";
import { PersonAvatar } from "./person-avatar";
import { PersonPhotosRow } from "./person-photos-row";
import { parseHandles } from "@/lib/publishing/collab-suggestions";
import { createBrandPerson, removePersonPhoto, renameBrandPerson, setPersonInstagram, uploadPersonPhoto, type BrandPerson } from "./people-types";

interface Props {
  brandId: string;
  /** The person to edit; none to add someone new. */
  person?: BrandPerson;
  onClose: () => void;
}

/** Add a person (name and an optional face photo), or rename one and change or remove their photo. */
export function PersonDialog({ brandId, person, onClose }: Props) {
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(person?.name ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [dropPhoto, setDropPhoto] = useState(false);
  const [instagram, setInstagram] = useState(person?.instagramHandle ? `@${person.instagramHandle}` : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function pick(next: File | null) {
    setError(null);
    if (!next) return;
    const refusal = photoRefusal({ name: next.name, type: next.type, size: next.size });
    if (refusal) return setError(refusal.message);
    setFile(next);
    setDropPhoto(false);
    setPreview(URL.createObjectURL(next));
  }
  // The local preview link is let go when it changes or the dialog closes.
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  async function save() {
    const clean = name.trim();
    if (!clean) return setError("Give the person a name.");
    const handle = parseHandles(instagram, 1);
    if (!handle.ok) return setError(handle.problem);
    setBusy(true);
    setError(null);
    try {
      const id = person ? person.id : (await createBrandPerson(brandId, clean)).id;
      if (person && clean !== person.name) await renameBrandPerson(person.id, clean);
      if ((handle.handles[0] ?? "") !== (person?.instagramHandle ?? "")) await setPersonInstagram(id, handle.handles[0] ?? "");
      if (file) {
        try {
          await uploadPersonPhoto(id, file);
        } catch (err) {
          // The person is saved either way; only the photo needs another go.
          toast.error((err as Error).message);
        }
      } else if (person && dropPhoto && person.photoUrl) {
        await removePersonPhoto(person.id);
      }
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
      toast.success(person ? "Saved" : `Added ${clean}`);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const shownPhoto = preview ?? (dropPhoto ? null : (person?.photoUrl ?? null));
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{person ? `Edit ${person.name}` : "Add a person"}</DialogTitle>
          <DialogDescription>Someone who appears in this brand&apos;s footage. You tag them on clips and photos in the library.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="flex items-center gap-4">
            <PersonAvatar name={name || "?"} photoUrl={shownPhoto} className="size-16 text-lg" />
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => fileInput.current?.click()}>
                <ImagePlus className="mr-1.5 h-4 w-4" aria-hidden />
                {shownPhoto ? "Change photo" : "Add photo"}
              </Button>
              {shownPhoto && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setFile(null);
                    setPreview(null);
                    setDropPhoto(true);
                  }}
                >
                  <Trash2 className="mr-1.5 h-4 w-4" aria-hidden /> Remove photo
                </Button>
              )}
              <input ref={fileInput} type="file" accept="image/*,.heic,.heif" className="hidden" onChange={(e) => pick(e.target.files?.[0] ?? null)} aria-label="Face photo" />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">A clear face photo, up to 10 MB.</p>
          {person ? (
            <PersonPhotosRow personId={person.id} hasMainPhoto={Boolean(shownPhoto)} disabled={busy} />
          ) : (
            <p className="text-xs text-muted-foreground">Add a few photos in different looks and lighting. Matching gets much better with 3 to 5. You can add more once the person is saved.</p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="person-name">Name</Label>
            <Input id="person-name" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} placeholder="Jordan" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="person-instagram">Instagram</Label>
            <Input id="person-instagram" value={instagram} maxLength={60} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => { setError(null); setInstagram(e.target.value); }} placeholder="@username" />
            <p className="text-xs text-muted-foreground">Suggested in &quot;Collab with&quot; when this person is on screen.</p>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              {person ? "Save" : "Add person"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
