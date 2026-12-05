"use client";

import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { PlatformUsageView } from "@/app/api/support/platform-usage/route";

const PURPOSE_LABEL: Record<string, string> = {
  asset_tagging: "Tagging",
  event_name: "Event names",
  conversation_naming: "Chat names",
  brand_research: "Brand research",
};

async function load(): Promise<PlatformUsageView> {
  const res = await fetch("/api/support/platform-usage", { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as PlatformUsageView & { error?: string };
  if (!res.ok || !json.rows) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/** Support: this month's spend on Nekter's platform key, per organization. Read only. */
export default function PlatformKeyPage() {
  const { data, isLoading, isError } = useQuery({ queryKey: ["support-platform-usage"], queryFn: load, refetchInterval: 60_000 });
  const total = (data?.rows ?? []).reduce((sum, r) => sum + r.totalUsd, 0);

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">Platform key</h2>
        <p className="text-sm text-muted-foreground">
          What organizations without their own Anthropic key spent on Nekter&apos;s key this month (since{" "}
          {data ? new Date(data.monthStart).toLocaleDateString() : "the 1st"}). Each organization stops at {data ? usd(data.allowanceUsd) : "its allowance"} a month.
        </p>
        {data && !data.on && <p className="mt-1 text-sm text-muted-foreground">The platform key is off: PLATFORM_KEY_WORKSPACE_ID is not set.</p>}
      </div>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {isError && <p className="text-sm text-destructive">Couldn&apos;t load the spend.</p>}
      {data && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              {data.rows.length} organization{data.rows.length === 1 ? "" : "s"}, {usd(total)} in all
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col divide-y">
            {data.rows.length === 0 && <p className="py-3 text-sm text-muted-foreground">Nothing spent this month.</p>}
            {data.rows.map((r) => (
              <div key={r.workspaceId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{r.workspace}</p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {r.purposes.map((p) => (
                      <Badge key={p} variant="secondary">
                        {PURPOSE_LABEL[p] ?? p}
                      </Badge>
                    ))}
                  </div>
                </div>
                <div className="text-right text-sm tabular-nums">
                  <p className="font-medium">{usd(r.totalUsd)}</p>
                  <p className="text-muted-foreground">{r.calls} calls</p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
