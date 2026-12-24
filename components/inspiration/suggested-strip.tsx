"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PersonAvatar } from "@/components/assets/person-avatar";
import type { InspirationAccountView } from "@/lib/inspiration/types";
import { approveCreator, inspirationKey, removeCreator, short } from "./use-inspiration";

/** Creators waiting for a person to approve or dismiss them. */
export function SuggestedStrip({ brandId, accounts, canEdit }: { brandId: string; accounts: InspirationAccountView[]; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  async function answer(a: InspirationAccountView, approve: boolean) {
    setBusy(a.id);
    try {
      await (approve ? approveCreator(a.id) : removeCreator(a.id));
      await queryClient.invalidateQueries({ queryKey: inspirationKey(brandId) });
      toast.success(approve ? `Approved @${a.handle}` : `Dismissed @${a.handle}`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label="Suggested creators" className="space-y-2 rounded-lg border border-dashed p-3">
      <h3 className="text-sm font-medium">Suggested</h3>
      <ul className="flex flex-wrap gap-2">
        {accounts.map((a) => (
          <li key={a.id} className="flex items-center gap-2 rounded-lg border bg-card py-1.5 pl-2 pr-1.5">
            <PersonAvatar name={a.handle} photoUrl={a.pictureUrl} />
            <span className="min-w-0">
              <a href={`https://www.instagram.com/${a.handle}/`} target="_blank" rel="noopener noreferrer" className="block truncate text-sm font-medium hover:underline">
                @{a.handle}
              </a>
              <span className="block text-xs tabular-nums text-muted-foreground">
                {a.followers !== null ? `${short(a.followers)} followers` : "Followers not shown"}
                {a.suggestedBy === "claude" && " · from Claude"}
              </span>
            </span>
            {canEdit && (
              <span className="flex gap-1">
                <Button size="sm" disabled={busy !== null} onClick={() => void answer(a, true)}>
                  {busy === a.id ? <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden /> : <Check className="mr-1 h-4 w-4" aria-hidden />}
                  Approve
                </Button>
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void answer(a, false)}>
                  <X className="mr-1 h-4 w-4" aria-hidden /> Dismiss
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
