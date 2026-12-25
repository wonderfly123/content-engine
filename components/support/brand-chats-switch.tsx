"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

async function setChats(brandId: string, enabled: boolean): Promise<void> {
  const res = await fetch(`/api/brands/${encodeURIComponent(brandId)}/chats`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error ?? `HTTP ${res.status}`);
  }
}

/** Support > Organizations: Chats on or off for one brand. Only Nekter Support can change it. */
export function BrandChatsSwitch({ brandId, brandName, enabled }: { brandId: string; brandName: string; enabled: boolean }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (next: boolean) => setChats(brandId, next),
    onSuccess: async () => {
      // The sidebar's brand list carries the switch too, for a Support person who belongs to the brand.
      void qc.invalidateQueries({ queryKey: ["brands"] });
      await qc.invalidateQueries({ queryKey: ["support-connections"] });
      toast.success("Saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const id = `chats-${brandId}`;

  return (
    <div className="flex items-center gap-2">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        Chats
      </Label>
      <Switch id={id} aria-label={`Chats for ${brandName}`} checked={save.isPending ? Boolean(save.variables) : enabled} disabled={save.isPending} onCheckedChange={(next) => save.mutate(next)} />
    </div>
  );
}
