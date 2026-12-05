"use client";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { SupportUser } from "@/app/api/support/users/route";

interface Props {
  /** The disabled person being deleted; the dialog is open while this is set. */
  person: SupportUser | null;
  busy: boolean;
  onClose: () => void;
  onDelete: () => void;
}

/** Confirms deleting a disabled person: says exactly what goes, what stays, and that it cannot be undone. */
export function DeletePersonDialog({ person, busy, onClose, onDelete }: Props) {
  return (
    <Dialog open={Boolean(person)} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {person?.name || person?.email}?</DialogTitle>
          <DialogDescription>
            {person?.name ? `${person.email}. ` : ""}This cannot be undone.
          </DialogDescription>
        </DialogHeader>

        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>Their sign-in is deleted. They can no longer sign in, and Claude&apos;s connector stops working for them.</li>
          <li>They are removed from every organization, and the invitations they sent that are still waiting are cancelled.</li>
          <li>Their texting phone number is removed.</li>
          <li>An organization only they administer is deleted too, but only if it has no brands. If it has brands, nothing is deleted and you will be told.</li>
          <li>Everything they made in other organizations (uploads, drafts, cuts, notes) stays. It will show a short ID instead of their name.</li>
        </ul>

        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="destructive" onClick={onDelete} disabled={busy}>
            {busy ? "Deleting…" : `Delete ${person?.email ?? ""}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
