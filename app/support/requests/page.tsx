"use client";

import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { fetchRequestEmails, fetchRequests, patchRequest, REQUESTS_KEY, requestsKey } from "@/components/support/requests-api";
import { RequestsTable, STATUS_LABEL } from "@/components/support/requests-table";
import { Button } from "@/components/ui/button";
import type { RequestDecision, RequestStatus } from "@/lib/auth/access-requests";

const STATUSES: RequestStatus[] = ["new", "approved", "joined", "declined"];
const DONE: Record<RequestDecision, string> = { approve: "Approved", decline: "Declined", reopen: "Reopened" };

/** Writes text that is still being fetched. Safari only allows the clipboard if the write starts with the click. */
async function copyWhenReady(text: Promise<string>): Promise<void> {
  if (typeof ClipboardItem === "undefined") return navigator.clipboard.writeText(await text);
  await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
}

/** Support > Requests: people who asked for access (the sign-in page's form, or a Google sign-in with no account). */
export default function RequestsPage() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<RequestStatus>("new");
  const [page, setPage] = useState(1);
  const requests = useQuery({
    queryKey: requestsKey(filter, page),
    queryFn: () => fetchRequests(filter, page),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });

  const decide = useMutation({
    mutationFn: patchRequest,
    onSuccess: (view, v) => {
      const key = requestsKey(v.status, v.page);
      qc.setQueryData(key, view);
      // Every other page and status has moved too.
      void qc.invalidateQueries({ queryKey: REQUESTS_KEY, predicate: (q) => q.queryKey[1] !== key[1] || q.queryKey[2] !== key[2] });
      toast.success(DONE[v.action]);
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const data = requests.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  // Nothing left on this page (an action or a refresh emptied it): step back.
  if (data && !requests.isPlaceholderData && page > 1 && data.requests.length === 0) setPage(Math.min(page - 1, pages));

  const choose = (status: RequestStatus) => {
    setFilter(status);
    setPage(1);
  };

  const copy = async () => {
    const emails = fetchRequestEmails(filter);
    try {
      await copyWhenReady(emails.then((list) => list.join(", ")));
      const n = (await emails).length;
      toast.success(n === 1 ? "Copied 1 email" : `Copied ${n} emails`);
    } catch {
      toast.error("Couldn't copy the emails.");
    }
  };

  const first = data ? (data.page - 1) * data.pageSize + 1 : 0;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">Requests</h2>
        <p className="text-sm text-muted-foreground">People who asked for access. Approving lets that email sign in with Google and start their own organization.</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by status">
          {STATUSES.map((s) => (
            <Button key={s} size="sm" variant={filter === s ? "default" : "outline"} aria-pressed={filter === s} className="rounded-full" onClick={() => choose(s)}>
              {STATUS_LABEL[s]} {data?.counts[s] ?? 0}
            </Button>
          ))}
        </div>
        <Button size="sm" variant="outline" onClick={copy} disabled={!data?.counts[filter]}>Copy emails</Button>
      </div>

      {requests.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {requests.isError && <p className="text-sm text-destructive">Couldn&apos;t load requests.</p>}

      {data && (
        <>
          <RequestsTable
            rows={data.requests}
            empty={`No ${STATUS_LABEL[filter].toLowerCase()} requests.`}
            // While the next view loads, the rows shown are still the previous one's.
            busy={decide.isPending || requests.isPlaceholderData}
            onDecide={(id, action) => decide.mutate({ id, action, status: filter, page })}
          />
          {pages > 1 && data.requests.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <p className="text-muted-foreground tabular-nums">
                Showing {first}–{first + data.requests.length - 1} of {data.total}
              </p>
              <nav aria-label="Pages" className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => setPage(page - 1)} disabled={page <= 1 || requests.isPlaceholderData}>Previous</Button>
                <span className="tabular-nums">Page {data.page} of {pages}</span>
                <Button size="sm" variant="outline" onClick={() => setPage(page + 1)} disabled={page >= pages || requests.isPlaceholderData}>Next</Button>
              </nav>
            </div>
          )}
        </>
      )}
    </div>
  );
}
