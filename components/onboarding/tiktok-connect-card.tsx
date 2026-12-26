"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Music2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { TikTokAccountStatus } from "@/lib/connections/tiktok-account";
import { cn } from "@/lib/utils";

/** Settings > Social accounts: connect, reconnect or disconnect the brand's TikTok account. */
export function TikTokConnectCard({ brandId, account }: { brandId: string; account: TikTokAccountStatus }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const connected = account.status === "connected";
  const state = connected ? `Connected${account.accountName ? `: ${account.accountName}` : ""}` : account.status ? "Needs reconnecting" : "Not connected";

  const disconnect = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/tiktok/account?${new URLSearchParams({ brandId })}`, { method: "DELETE" });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
    },
    onSuccess: () => { toast.success("TikTok disconnected"); void qc.invalidateQueries({ queryKey: ["tiktok-account", brandId] }); router.refresh(); },
    onError: (e) => toast.error((e as Error).message),
    onSettled: () => setAsking(false),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">TikTok</CardTitle>
        <CardDescription>Connect the brand&apos;s TikTok account to schedule finished videos to it.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant={connected ? "outline" : "default"} size="sm">
            {/* A full page load: the route sets a cookie and goes on to TikTok. */}
            <a href={`/api/oauth/tiktok/start?${new URLSearchParams({ brandId })}`}>
              {account.status ? "Reconnect" : "Connect"} TikTok
              <ExternalLink className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </Button>
          {account.status && !asking && <Button variant="ghost" size="sm" onClick={() => setAsking(true)}>Disconnect</Button>}
          {asking && (
            <>
              <span className="text-sm">Disconnect this TikTok account?</span>
              <Button variant="destructive" size="sm" onClick={() => disconnect.mutate()} disabled={disconnect.isPending}>{disconnect.isPending ? "Disconnecting…" : "Disconnect"}</Button>
              <Button variant="ghost" size="sm" onClick={() => setAsking(false)} disabled={disconnect.isPending}>Cancel</Button>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm">
          <span className="flex items-center gap-2 font-medium"><Music2 className="h-4 w-4" aria-hidden="true" />TikTok</span>
          <span className={cn("min-w-0 break-words", connected ? "text-green-600" : account.status ? "text-destructive" : "text-muted-foreground")}>{state}</span>
        </div>
      </CardContent>
    </Card>
  );
}
