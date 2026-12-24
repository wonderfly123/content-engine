"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, MoreHorizontal, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PersonAvatar } from "@/components/assets/person-avatar";
import type { InspirationAccountView } from "@/lib/inspiration/types";
import { cn } from "@/lib/utils";
import { inspirationKey, refreshCreator, removeCreator, short } from "./use-inspiration";

interface Props {
  brandId: string;
  accounts: InspirationAccountView[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  canEdit: boolean;
}

/** The approved creators: press one to see only their reels. */
export function CreatorChips({ brandId, accounts, selected, onSelect, canEdit }: Props) {
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<InspirationAccountView | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => queryClient.invalidateQueries({ queryKey: inspirationKey(brandId) });

  async function refresh(a: InspirationAccountView) {
    setRefreshing(a.id);
    try {
      const { account, reels } = await refreshCreator(a.id);
      await reload();
      if (account.lastError) toast.error(account.lastError);
      else toast.success(`Refreshed @${a.handle}: ${reels} ${reels === 1 ? "reel" : "reels"}`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setRefreshing(null);
    }
  }

  async function remove(a: InspirationAccountView) {
    setBusy(true);
    try {
      await removeCreator(a.id);
      if (selected === a.id) onSelect(null);
      await reload();
      toast.success(`Removed @${a.handle}`);
      setRemoving(null);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <ul className="flex flex-wrap gap-2" aria-label="Creators">
        {accounts.map((a) => (
          <li key={a.id} className={cn("flex max-w-72 items-center rounded-lg border bg-card", selected === a.id && "border-primary bg-accent")}>
            <button type="button" aria-pressed={selected === a.id} onClick={() => onSelect(selected === a.id ? null : a.id)} className="flex min-w-0 items-center gap-2 rounded-lg py-1.5 pl-2 pr-2 text-left hover:bg-accent/40">
              {refreshing === a.id ? <Loader2 className="size-8 animate-spin p-1.5 text-muted-foreground" aria-hidden /> : <PersonAvatar name={a.handle} photoUrl={a.pictureUrl} />}
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">@{a.handle}</span>
                {refreshing === a.id ? (
                  <span role="status" className="block text-xs text-muted-foreground">Refreshing…</span>
                ) : (
                  a.followers !== null && <span className="block text-xs tabular-nums text-muted-foreground">{short(a.followers)} followers</span>
                )}
                {a.lastError && <span className="block text-xs text-destructive">{a.lastError}</span>}
              </span>
            </button>
            {canEdit && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="mr-1 h-8 w-8 shrink-0" aria-label={`Options for @${a.handle}`}>
                    <MoreHorizontal className="h-4 w-4" aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem disabled={refreshing !== null} onSelect={() => void refresh(a)}>
                    <RefreshCw className="mr-2 h-4 w-4" aria-hidden /> Refresh
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setRemoving(a)} className="text-destructive focus:text-destructive">
                    <Trash2 className="mr-2 h-4 w-4" aria-hidden /> Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </li>
        ))}
      </ul>
      {removing && (
        <Dialog open onOpenChange={(o) => !o && !busy && setRemoving(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Remove @{removing.handle}?</DialogTitle>
              <DialogDescription>Their reels come off this tab. Nothing changes on Instagram.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <Button variant="destructive" disabled={busy} onClick={() => void remove(removing)}>
                {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
                Remove
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
