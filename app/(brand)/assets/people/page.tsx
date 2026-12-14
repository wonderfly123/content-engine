"use client";

import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Loader2, MoreHorizontal, Pencil, Trash2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PersonAvatar } from "@/components/assets/person-avatar";
import { PersonDialog } from "@/components/assets/person-dialog";
import { removeBrandPerson, useBrandPeople, type BrandPerson } from "@/components/assets/people-types";
import { useBrandStore, useCan } from "@/lib/stores/brand-store";
import { HoverTip } from "@/components/ui/hover-tip";

const assetsLabel = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "asset" : "assets"}`;

/** Assets > People: who appears in this brand's footage, to tag on clips and photos and find them later. */
export default function AssetPeoplePage() {
  const brand = useBrandStore((s) => s.active);
  const brandsLoaded = useBrandStore((s) => s.loaded);
  const people = useBrandPeople(brand?.id);
  // A Viewer sees who is in the footage but cannot add, rename or remove people.
  const canEdit = useCan("edit");
  const [editing, setEditing] = useState<BrandPerson | "new" | null>(null);
  const [removing, setRemoving] = useState<BrandPerson | null>(null);

  if (!brand) return <p className="text-sm text-muted-foreground">{brandsLoaded ? "No brand selected." : "Loading…"}</p>;

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <Link href="/assets" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Back to library
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">People</h2>
          <p className="mt-1 text-sm text-muted-foreground">Who appears in this brand&apos;s footage. Tag them on clips and photos, then open a person to see everything they&apos;re in.</p>
        </div>
        {canEdit && (
          <Button onClick={() => setEditing("new")}>
            <UserPlus className="mr-1.5 h-4 w-4" aria-hidden /> Add person
          </Button>
        )}
      </div>

      {people.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : people.error ? (
        <div role="alert" className="flex items-center justify-between rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
          {(people.error as Error).message}
          <Button size="sm" variant="outline" onClick={() => void people.refetch()}>
            Try again
          </Button>
        </div>
      ) : (people.data ?? []).length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">No people yet. Add the people who appear in this brand&apos;s footage, starting with yourself.</div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {(people.data ?? []).map((p) => (
            <li key={p.id} className="relative rounded-lg border bg-card transition-colors hover:bg-accent/40">
              <Link href={`/assets?person=${p.id}`} className="flex items-center gap-3 p-4 pr-12" aria-label={`See the ${assetsLabel(p.assetCount)} ${p.name} is tagged in`}>
                <PersonAvatar name={p.name} photoUrl={p.photoUrl} className="size-14 text-base" />
                <span className="min-w-0">
                  <HoverTip content={p.name}><span className="block truncate font-medium">
                    {p.name}
                  </span></HoverTip>
                  <span className="block text-sm tabular-nums text-muted-foreground">{assetsLabel(p.assetCount)}</span>
                  {p.instagramHandle && <span className="block truncate text-xs text-muted-foreground">@{p.instagramHandle}</span>}
                </span>
              </Link>
              {canEdit && <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="absolute right-2 top-2 h-8 w-8" aria-label={`Options for ${p.name}`}>
                    <MoreHorizontal className="h-4 w-4" aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setEditing(p)}>
                    <Pencil className="mr-2 h-4 w-4" aria-hidden /> Rename or change photo
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setRemoving(p)} className="text-destructive focus:text-destructive">
                    <Trash2 className="mr-2 h-4 w-4" aria-hidden /> Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>}
            </li>
          ))}
        </ul>
      )}
      {editing && <PersonDialog key={editing === "new" ? "new" : editing.id} brandId={brand.id} person={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
      {removing && <RemovePersonDialog person={removing} onClose={() => setRemoving(null)} />}
    </div>
  );
}

/** Confirms removing a person: their tags come off every asset; the assets stay. */
function RemovePersonDialog({ person, onClose }: { person: BrandPerson; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  async function remove() {
    setBusy(true);
    try {
      await removeBrandPerson(person.id);
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
      toast.success(`Removed ${person.name}`);
      onClose();
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Remove {person.name}?</DialogTitle>
          <DialogDescription>
            {person.assetCount > 0 ? `Their tag comes off ${assetsLabel(person.assetCount)}. ` : ""}The clips and photos stay in the library. You can&apos;t undo this.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void remove()}>
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
            Remove
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
