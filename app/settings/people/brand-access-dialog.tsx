"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

export interface BrandChoice {
  id: string;
  name: string;
}

interface Props {
  /** "add" asks for an email too; "edit" only changes brands. */
  mode: "add" | "edit";
  /** Who is being edited (shown in the title). */
  who?: string;
  brands: BrandChoice[];
  /** Current brands; null means all. */
  initial: string[] | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (input: { email: string; brandIds: string[] | null }) => void;
}

/** Add a person, or change which brands someone sees: All brands, or at least one picked. */
export function BrandAccessDialog({ mode, who, brands, initial, busy, error, onClose, onSave }: Props) {
  const [email, setEmail] = useState("");
  const [all, setAll] = useState(initial === null);
  const [picked, setPicked] = useState<string[]>(initial ?? []);
  const toggle = (id: string, on: boolean) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)));
  const ready = (mode === "edit" || email.trim().length > 3) && (all || picked.length > 0);

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === "add" ? "Add or invite a person" : `Brands for ${who ?? "this person"}`}</DialogTitle>
          <DialogDescription>
            {mode === "add"
              ? "They join as staff and only see the brands you pick. If they have no account yet, they get an email invite and join when they sign in with Google."
              : "They only see the brands you pick."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !busy) onSave({ email: email.trim(), brandIds: all ? null : picked });
          }}
        >
          {mode === "add" && (
            <div className="space-y-1.5">
              <Label htmlFor="person-email">Email</Label>
              <Input id="person-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
              <p className="text-xs text-muted-foreground">Role: Staff</p>
            </div>
          )}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="brands-all">All brands</Label>
              <Switch id="brands-all" checked={all} onCheckedChange={setAll} />
            </div>
            {!all && (
              <ul className="max-h-60 space-y-2 overflow-auto rounded-md border p-3">
                {brands.length === 0 && <li className="text-sm text-muted-foreground">No brands yet.</li>}
                {brands.map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-4">
                    <Label htmlFor={`brand-${b.id}`} className="font-normal">
                      {b.name}
                    </Label>
                    <Switch id={`brand-${b.id}`} checked={picked.includes(b.id)} onCheckedChange={(on) => toggle(b.id, on)} />
                  </li>
                ))}
              </ul>
            )}
            {!all && picked.length === 0 && <p className="text-xs text-muted-foreground">Pick at least one brand, or All brands.</p>}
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
            <Button type="submit" disabled={busy || !ready}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              {mode === "add" ? "Add or invite" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
