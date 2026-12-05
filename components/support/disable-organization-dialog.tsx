"use client";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface Props {
  /** The organization being disabled; the dialog is open while this is set. */
  organization: { id: string; name: string; people: number } | null;
  busy: boolean;
  onClose: () => void;
  onDisable: () => void;
}

/** Confirms disabling an organization: says who loses access and that Enable undoes it. */
export function DisableOrganizationDialog({ organization, busy, onClose, onDisable }: Props) {
  return (
    <Dialog open={Boolean(organization)} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Disable {organization?.name}?</DialogTitle>
          <DialogDescription>
            {organization?.people ?? 0} {organization?.people === 1 ? "person" : "people"} will be told &quot;This organization is paused. Contact Nekter Support.&quot; and can reach none of its brands or content.
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">Nothing is deleted. Enable the organization again and everything is back as it was.</p>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="destructive" onClick={onDisable} disabled={busy}>
            {busy ? "Disabling…" : "Disable"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
