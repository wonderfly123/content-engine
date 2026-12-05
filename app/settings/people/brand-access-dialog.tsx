"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ROLE_LABEL, type OrganizationRole } from "@/lib/auth/roles";
import { RolePicker } from "./role-picker";

export interface BrandChoice {
  id: string;
  name: string;
}

interface Props {
  /** "add" asks for an email too; "edit" changes the role and brands of someone already in. */
  mode: "add" | "edit";
  /** Who is being edited (shown in the title). */
  who?: string;
  brands: BrandChoice[];
  /** Current brands; null means all. */
  initial: string[] | null;
  /** Current role (editor for a new person). */
  initialRole?: OrganizationRole;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (input: { email: string; role: OrganizationRole; brandIds: string[] | null }) => void;
}

/** Add a person, or change someone's role and brands. Brands: All brands, or at least one picked; an organization admin always has every brand, so the picker is hidden. */
export function BrandAccessDialog({ mode, who, brands, initial, initialRole = "editor", busy, error, onClose, onSave }: Props) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<OrganizationRole>(initialRole);
  const everyBrand = role === "organization_admin";
  const [all, setAll] = useState(initial === null);
  const [picked, setPicked] = useState<string[]>(initial ?? []);
  const toggle = (id: string, on: boolean) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)));
  const ready = (mode === "edit" || email.trim().length > 3) && (everyBrand || all || picked.length > 0);

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === "add" ? "Add or invite a person" : `Role and brands for ${who ?? "this person"}`}</DialogTitle>
          <DialogDescription>
            {mode === "add"
              ? "Pick their role and the brands they reach. If they have no account yet, they get an email invite and join when they sign in with Google."
              : `Now ${ROLE_LABEL[initialRole]}. Change their role or the brands they reach.`}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !busy) onSave({ email: email.trim(), role, brandIds: everyBrand || all ? null : picked });
          }}
        >
          {mode === "add" && (
            <div className="space-y-1.5">
              <Label htmlFor="person-email">Email</Label>
              <Input id="person-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
            </div>
          )}
          <RolePicker name={`role-${mode}`} value={role} onChange={setRole} disabled={busy} />
          {everyBrand ? (
            <p className="text-xs text-muted-foreground">An organization admin always reaches every brand.</p>
          ) : (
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
          )}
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
