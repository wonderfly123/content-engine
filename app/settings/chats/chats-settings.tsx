"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

interface Loaded {
  enabled: boolean;
  /** Only an organization admin can change it; everyone else sees it as read-only. */
  canEdit: boolean;
}

async function request(brandId: string, enabled?: boolean): Promise<Loaded> {
  const url = `/api/brands/${encodeURIComponent(brandId)}/chats`;
  const res = await fetch(
    url,
    enabled === undefined ? { cache: "no-store" } : { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) },
  );
  const json = (await res.json().catch(() => ({}))) as Partial<Loaded> & { error?: string };
  if (!res.ok || typeof json.enabled !== "boolean") throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as Loaded;
}

/** Settings > Chats: the on/off switch for the conversational editor on this brand. */
export function ChatsSettings({ brandId }: { brandId: string }) {
  const qc = useQueryClient();
  const key = ["brand-chats", brandId];
  const { data, isLoading, isError } = useQuery({ queryKey: key, queryFn: () => request(brandId) });
  const save = useMutation({
    mutationFn: (enabled: boolean) => request(brandId, enabled),
    onSuccess: (loaded) => {
      qc.setQueryData(key, loaded);
      // The sidebar's brand list carries the switch, so every page hides or shows Chats at once.
      void qc.invalidateQueries({ queryKey: ["brands"] });
      toast.success("Saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const on = save.isPending ? Boolean(save.variables) : data?.enabled;

  return (
    <Card className="max-w-2xl">
      <CardContent className="p-6">
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {isError && <p className="text-sm text-muted-foreground">Couldn&apos;t load this setting. Try again in a moment.</p>}
        {data && (
          <div className="flex items-start justify-between gap-6">
            <div className="space-y-1">
              <Label htmlFor="chats-switch" className="text-base font-semibold">
                Chats
              </Label>
              <p id="chats-switch-help" className="text-sm text-muted-foreground">
                Make and edit videos by chatting with the editor. Turn off to hide it for this brand.
              </p>
              {!data.canEdit && <p className="text-sm text-muted-foreground">Only an organization admin can change this.</p>}
            </div>
            <Switch
              id="chats-switch"
              aria-describedby="chats-switch-help"
              checked={Boolean(on)}
              disabled={!data.canEdit || save.isPending}
              onCheckedChange={(next) => save.mutate(next)}
              className="mt-1"
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
