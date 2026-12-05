"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SupportProblem } from "@/app/api/support/errors/route";

async function request(patch?: { id: string; resolved: boolean }): Promise<SupportProblem[]> {
  const res = await fetch(
    "/api/support/errors",
    patch ? { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) } : { cache: "no-store" },
  );
  const json = (await res.json().catch(() => ({}))) as { problems?: SupportProblem[]; error?: string };
  if (!res.ok || !json.problems) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json.problems;
}

function Row({ p, busy, onResolve }: { p: SupportProblem; busy: boolean; onResolve: (resolved: boolean) => void }) {
  return (
    <div className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{p.summary}</p>
          <p className="text-sm text-muted-foreground">
            {new Date(p.createdAt).toLocaleString()} · {p.workspace}
            {p.brand ? ` · ${p.brand}` : ""} · {p.who}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="secondary">{p.stage}</Badge>
          {p.resolvedAt ? (
            <Button size="sm" variant="ghost" onClick={() => onResolve(false)} disabled={busy}>Reopen</Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => onResolve(true)} disabled={busy}>Mark resolved</Button>
          )}
        </div>
      </div>
      {(p.detail || p.context) && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Details</summary>
          {p.detail && <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">{p.detail}</pre>}
          {p.context && <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">{JSON.stringify(p.context, null, 2)}</pre>}
        </details>
      )}
    </div>
  );
}

/** Support: problems teammates' Claude Code reported through the connector, newest first (the last 200). */
export default function SupportProblemsPage() {
  const qc = useQueryClient();
  const key = ["support-problems"];
  const { data, isLoading, isError } = useQuery({ queryKey: key, queryFn: () => request(), refetchInterval: 60_000 });
  const resolve = useMutation({
    mutationFn: (patch: { id: string; resolved: boolean }) => request(patch),
    onSuccess: (problems, v) => {
      qc.setQueryData(key, problems);
      toast.success(v.resolved ? "Marked resolved" : "Reopened");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const rows = data ?? [];
  const open = rows.filter((p) => !p.resolvedAt);
  const done = rows.filter((p) => p.resolvedAt);

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">Problems</h2>
        <p className="text-sm text-muted-foreground">What went wrong for people editing with Claude Code, as their Claude reported it. Secrets and home folders are removed before saving.</p>
      </div>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {isError && <p className="text-sm text-destructive">Couldn&apos;t load problems.</p>}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Open ({open.length})</CardTitle></CardHeader>
        <CardContent className="flex flex-col divide-y">
          {!isLoading && open.length === 0 && <p className="py-3 text-sm text-muted-foreground">Nothing open.</p>}
          {open.map((p) => <Row key={p.id} p={p} busy={resolve.isPending} onResolve={(resolved) => resolve.mutate({ id: p.id, resolved })} />)}
        </CardContent>
      </Card>
      {done.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Resolved ({done.length})</CardTitle></CardHeader>
          <CardContent className="flex flex-col divide-y">
            {done.map((p) => <Row key={p.id} p={p} busy={resolve.isPending} onResolve={(resolved) => resolve.mutate({ id: p.id, resolved })} />)}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
