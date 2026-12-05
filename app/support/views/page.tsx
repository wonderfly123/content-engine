"use client";

import { useQuery } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import type { SupportViewLogEntry } from "@/app/api/support/views/route";

async function load(): Promise<SupportViewLogEntry[]> {
  const res = await fetch("/api/support/views", { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as { views?: SupportViewLogEntry[]; error?: string };
  if (!res.ok || !json.views) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json.views;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "Still open (ends within the hour)");

/** Support > Views: every time Nekter Support opened an organization. */
export default function ViewsPage() {
  const { data, isLoading, error } = useQuery({ queryKey: ["support-views"], queryFn: load });
  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">Views</h2>
        <p className="text-sm text-muted-foreground">Every time Nekter Support opened an organization to look at it. Views are read-only and last up to an hour.</p>
      </div>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="text-sm text-destructive">{(error as Error).message}</p>}
      {data && data.length === 0 && <p className="text-sm text-muted-foreground">No views yet.</p>}
      {data && data.length > 0 && (
        <Card>
          <CardContent className="overflow-x-auto pt-4">
            <table className="w-full text-left text-sm">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Who</th>
                  <th className="py-2 pr-4 font-medium">Organization</th>
                  <th className="py-2 pr-4 font-medium">Started</th>
                  <th className="py-2 font-medium">Ended</th>
                </tr>
              </thead>
              <tbody>
                {data.map((v) => (
                  <tr key={v.id} className="border-t">
                    <td className="py-2 pr-4">{v.who}</td>
                    <td className="py-2 pr-4">{v.organization}</td>
                    <td className="py-2 pr-4">{when(v.startedAt)}</td>
                    <td className="py-2">{when(v.endedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
