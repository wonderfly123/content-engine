"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import type { SupportUser } from "@/app/api/support/users/route";
import type { SupportWorkspace } from "@/app/api/support/workspaces/route";
import type { ApproveChoice } from "./people-api";

interface Props {
  /** The person being approved; the dialog is open while this is set. */
  person: SupportUser | null;
  workspaces: SupportWorkspace[];
  /** The approver's own home organization, where the picker starts. */
  homeWorkspaceId: string | null;
  busy: boolean;
  onClose: () => void;
  onApprove: (choice: ApproveChoice) => void;
  onDecline: () => void;
}

/** Approve someone who signed up: User or Nekter Support, then an existing organization (all brands or some) or their own. */
export function ApproveDialog({ person, workspaces, homeWorkspaceId, busy, onClose, onApprove, onDecline }: Props) {
  const [role, setRole] = useState<"user" | "support">("user");
  const [where, setWhere] = useState<"workspace" | "own">("workspace");
  const [workspaceId, setWorkspaceId] = useState("");
  const [allBrands, setAllBrands] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);

  // Each time the dialog opens for someone, start from the defaults.
  useEffect(() => {
    if (!person) return;
    setRole("user");
    setWhere("workspace");
    setWorkspaceId(homeWorkspaceId && workspaces.some((w) => w.id === homeWorkspaceId) ? homeWorkspaceId : (workspaces[0]?.id ?? ""));
    setAllBrands(true);
    setPicked([]);
  }, [person, homeWorkspaceId, workspaces]);

  const workspace = workspaces.find((w) => w.id === workspaceId);
  const brands = workspace?.brandList ?? [];
  const noWorkspaces = workspaces.length === 0;
  const canApprove = where === "own" || (Boolean(workspace) && (allBrands || picked.length > 0));

  const approve = () => {
    if (where === "own") return onApprove({ role, placement: { kind: "own" } });
    onApprove({ role, placement: { kind: "workspace", workspaceId, brandIds: allBrands ? null : picked } });
  };

  return (
    <Dialog open={Boolean(person)} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Approve {person?.name || person?.email}</DialogTitle>
          <DialogDescription>{person?.name ? person.email : "Choose what they can do and where they start."}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="approve-role">Role</Label>
            <OptionSelect
              id="approve-role"
              value={role}
              onChange={(v) => setRole(v === "support" ? "support" : "user")}
              options={[
                { value: "user", label: "User" },
                { value: "support", label: "Nekter Support" },
              ]}
            />
            {role === "support" && <p className="text-xs text-muted-foreground">Nekter Support can open the Support area. It gives no access to any organization&apos;s brands.</p>}
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Where they go</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="approve-where" checked={where === "workspace"} onChange={() => setWhere("workspace")} disabled={noWorkspaces} />
              Add to an organization
            </label>
            {where === "workspace" && (
              <div className="ml-6 flex flex-col gap-3">
                <OptionSelect
                  ariaLabel="Organization"
                  value={workspaceId}
                  onChange={(v) => {
                    setWorkspaceId(v);
                    setAllBrands(true);
                    setPicked([]);
                  }}
                  options={workspaces.map((w) => ({ value: w.id, label: w.isYours ? `${w.name} (yours)` : w.name }))}
                  placeholder="Choose an organization"
                />
                <div className="flex flex-col gap-1.5">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="radio" name="approve-brands" checked={allBrands} onChange={() => setAllBrands(true)} />
                    All brands
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="radio" name="approve-brands" checked={!allBrands} onChange={() => setAllBrands(false)} disabled={brands.length === 0} />
                    Only some brands
                  </label>
                  {!allBrands && (
                    <div className="ml-6 flex max-h-40 flex-col gap-1 overflow-auto">
                      {brands.map((b) => (
                        <label key={b.id} className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={picked.includes(b.id)}
                            onChange={(e) => setPicked((p) => (e.target.checked ? [...p, b.id] : p.filter((id) => id !== b.id)))}
                          />
                          {b.name}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="approve-where" checked={where === "own"} onChange={() => setWhere("own")} />
              Their own organization
            </label>
            {where === "own" && <p className="ml-6 text-xs text-muted-foreground">A new organization with them as its Organization admin; they set up their first brand when they sign in.</p>}
          </fieldset>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {person?.status === "disabled" ? (
            <span />
          ) : (
            <Button variant="ghost" className="text-destructive" onClick={onDecline} disabled={busy}>
              Decline
            </Button>
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={approve} disabled={busy || !canApprove}>
              {busy ? "Approving…" : "Approve"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
