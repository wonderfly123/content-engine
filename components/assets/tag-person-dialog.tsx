"use client";

import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { tagPersonOnAssets, useBrandPeople } from "./people-types";

interface Props {
  brandId: string;
  assetIds: string[];
  onClose: () => void;
  onDone: () => void;
}

/** Tag one person on every selected asset, or take them off. */
export function TagPersonDialog({ brandId, assetIds, onClose, onDone }: Props) {
  const queryClient = useQueryClient();
  const people = useBrandPeople(brandId);
  const [personId, setPersonId] = useState("");
  const [busy, setBusy] = useState<"add" | "remove" | null>(null);
  const count = `${assetIds.length} ${assetIds.length === 1 ? "asset" : "assets"}`;

  async function run(action: "add" | "remove") {
    const person = people.data?.find((p) => p.id === personId);
    if (!person) return;
    setBusy(action);
    try {
      const done = await tagPersonOnAssets(brandId, personId, assetIds, action);
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
      toast.success(action === "add" ? `Tagged ${person.name} on ${done} ${done === 1 ? "asset" : "assets"}` : `Removed ${person.name} from ${done} ${done === 1 ? "asset" : "assets"}`);
      onDone();
      onClose();
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(null);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Tag a person</DialogTitle>
          <DialogDescription>Pick who appears in the {count} you selected.</DialogDescription>
        </DialogHeader>
        {people.data && people.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No people yet.{" "}
            <Link href="/assets/people" className="underline-offset-2 hover:underline">
              Add them on the People page
            </Link>
            .
          </p>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor="tag-person">Person</Label>
            <OptionSelect id="tag-person" value={personId} onChange={setPersonId} placeholder={people.isLoading ? "Loading…" : "Choose a person"} options={(people.data ?? []).map((p) => ({ value: p.id, label: p.name }))} disabled={Boolean(busy)} />
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={Boolean(busy)} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="outline" disabled={!personId || Boolean(busy)} onClick={() => void run("remove")}>
            {busy === "remove" && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
            Remove from {count}
          </Button>
          <Button disabled={!personId || Boolean(busy)} onClick={() => void run("add")}>
            {busy === "add" && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
            Tag {count}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
