"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { fetchRequests, patchRequest, REQUESTS_KEY } from "@/components/support/requests-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { SupportAccessRequest } from "@/app/api/support/access-requests/route";
import type { RequestDecision, RequestStatus } from "@/lib/auth/access-requests";

const STATUSES: RequestStatus[] = ["new", "approved", "joined", "declined"];
const STATUS_LABEL: Record<RequestStatus, string> = { new: "New", approved: "Approved", joined: "Joined", declined: "Declined" };
const SOURCE_LABEL: Record<SupportAccessRequest["source"], string> = { google: "Google sign-in", form: "Email form" };
const DONE: Record<RequestDecision, string> = { approve: "Approved", decline: "Declined", reopen: "Reopened" };

function Row({ r, busy, onDecide }: { r: SupportAccessRequest; busy: boolean; onDecide: (action: RequestDecision) => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0 flex-1 basis-64">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span className="truncate">{r.name ? `${r.name} · ${r.email}` : r.email}</span>
          <Badge variant={r.status === "new" ? "default" : r.status === "declined" ? "outline" : "secondary"}>{STATUS_LABEL[r.status]}</Badge>
        </p>
        <p className="text-sm text-muted-foreground">
          {SOURCE_LABEL[r.source]} · requested {new Date(r.createdAt).toLocaleDateString()}
          {r.requestCount > 1 ? ` · asked ${r.requestCount} times` : ""}
          {r.status === "approved" ? " · waiting for them to sign in" : ""}
          {r.instagram && (
            <>
              {" · "}
              <a href={`https://www.instagram.com/${r.instagram}/`} target="_blank" rel="noopener noreferrer" className="rounded-sm underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                @{r.instagram}
              </a>
            </>
          )}
        </p>
        {r.reason && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{r.reason}</p>}
      </div>
      <div className="flex gap-2">
        {r.status === "new" && (
          <>
            <Button size="sm" onClick={() => onDecide("approve")} disabled={busy}>Approve</Button>
            <Button size="sm" variant="ghost" onClick={() => onDecide("decline")} disabled={busy}>Decline</Button>
          </>
        )}
        {r.status === "approved" && <Button size="sm" variant="outline" onClick={() => onDecide("reopen")} disabled={busy}>Undo</Button>}
        {r.status === "declined" && <Button size="sm" variant="outline" onClick={() => onDecide("reopen")} disabled={busy}>Reopen</Button>}
      </div>
    </div>
  );
}

/** Support > Requests: people who asked for access (the sign-in page's form, or a Google sign-in with no account). */
export default function RequestsPage() {
  const qc = useQueryClient();
  const requests = useQuery({ queryKey: REQUESTS_KEY, queryFn: fetchRequests, refetchInterval: 60_000 });
  const [filter, setFilter] = useState<RequestStatus>("new");

  const decide = useMutation({
    mutationFn: patchRequest,
    onSuccess: (rows, v) => {
      qc.setQueryData(REQUESTS_KEY, rows);
      toast.success(DONE[v.action]);
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const all = requests.data ?? [];
  const shown = all.filter((r) => r.status === filter);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shown.map((r) => r.email).join(", "));
      toast.success(shown.length === 1 ? "Copied 1 email" : `Copied ${shown.length} emails`);
    } catch {
      toast.error("Couldn't copy the emails.");
    }
  };

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">Requests</h2>
        <p className="text-sm text-muted-foreground">People who asked for access. Approving lets that email sign in with Google and start their own organization.</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by status">
          {STATUSES.map((s) => (
            <Button key={s} size="sm" variant={filter === s ? "default" : "outline"} aria-pressed={filter === s} className="rounded-full" onClick={() => setFilter(s)}>
              {STATUS_LABEL[s]} {all.filter((r) => r.status === s).length}
            </Button>
          ))}
        </div>
        <Button size="sm" variant="outline" onClick={copy} disabled={shown.length === 0}>Copy emails</Button>
      </div>

      {requests.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {requests.isError && <p className="text-sm text-destructive">Couldn&apos;t load requests.</p>}

      {requests.data && (
        <Card>
          <CardContent className="flex flex-col divide-y">
            {shown.length === 0 && <p className="py-3 text-sm text-muted-foreground">No {STATUS_LABEL[filter].toLowerCase()} requests.</p>}
            {shown.map((r) => (
              <Row key={r.id} r={r} busy={decide.isPending} onDecide={(action) => decide.mutate({ id: r.id, action })} />
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
