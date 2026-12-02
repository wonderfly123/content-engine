"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApproveDialog } from "@/components/admin/approve-dialog";
import { fetchPeople, fetchWorkspaces, patchPeople, PEOPLE_KEY, WORKSPACES_KEY, type ApproveChoice } from "@/components/admin/people-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { AdminUser } from "@/app/api/admin/users/route";

const STATUS_LABEL: Record<AdminUser["status"], string> = { waiting: "Waiting for approval", pending: "Not set up yet", active: "Active", disabled: "Disabled" };
const METHOD: Record<string, string> = { google: "Google", email: "Email" };

function Row({ u, busy, onApprove, onChange }: { u: AdminUser; busy: boolean; onApprove: () => void; onChange: (action: "disable" | "make_admin" | "make_user") => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">
          {u.name ? `${u.name} · ` : ""}
          {u.email}
          {u.isYou ? " (you)" : ""}
        </p>
        <p className="text-sm text-muted-foreground">
          {STATUS_LABEL[u.status]}
          {u.role === "admin" ? " · Admin" : ""}
          {u.provider ? ` · ${METHOD[u.provider] ?? u.provider}` : ""}
          {u.status === "waiting" && u.waitingSince ? ` · since ${new Date(u.waitingSince).toLocaleString()}` : u.lastSignInAt ? ` · last sign-in ${new Date(u.lastSignInAt).toLocaleDateString()}` : ""}
        </p>
      </div>
      <div className="flex gap-2">
        {u.status === "waiting" && (
          <>
            <Button size="sm" onClick={onApprove} disabled={busy}>Approve</Button>
            <Button size="sm" variant="ghost" onClick={() => onChange("disable")} disabled={busy}>Decline</Button>
          </>
        )}
        {u.status === "disabled" && <Button size="sm" onClick={onApprove} disabled={busy}>Re-enable</Button>}
        {u.status === "active" && !u.isYou && u.role === "user" && <Button size="sm" variant="outline" onClick={() => onChange("make_admin")} disabled={busy}>Make admin</Button>}
        {u.status === "active" && !u.isYou && u.role === "admin" && <Button size="sm" variant="outline" onClick={() => onChange("make_user")} disabled={busy}>Remove admin</Button>}
        {(u.status === "active" || u.status === "pending") && !u.isYou && <Button size="sm" variant="ghost" onClick={() => onChange("disable")} disabled={busy}>Disable</Button>}
      </div>
    </div>
  );
}

/** Admin: people who signed up. Anyone waiting is at the top; approving picks their role and where they start. */
export default function AdminPeoplePage() {
  const qc = useQueryClient();
  const people = useQuery({ queryKey: PEOPLE_KEY, queryFn: fetchPeople, refetchInterval: 60_000 });
  const workspaces = useQuery({ queryKey: WORKSPACES_KEY, queryFn: fetchWorkspaces });
  const [approving, setApproving] = useState<AdminUser | null>(null);

  const change = useMutation({
    mutationFn: patchPeople,
    onSuccess: (users, v) => {
      qc.setQueryData(PEOPLE_KEY, users);
      // A new workspace or member changes the workspace list too.
      qc.invalidateQueries({ queryKey: WORKSPACES_KEY });
      setApproving(null);
      toast.success(v.action === "approve" ? "Approved" : v.action === "disable" ? "Declined" : "Updated");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const rows = people.data ?? [];
  const waiting = rows.filter((u) => u.status === "waiting");
  const rest = rows.filter((u) => u.status !== "waiting");
  const run = (id: string) => (action: "disable" | "make_admin" | "make_user") => change.mutate({ id, action });

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">People</h2>
        <p className="text-sm text-muted-foreground">New sign-ups wait here until you approve them. Changes can take up to an hour to reach someone already signed in.</p>
      </div>
      {people.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {people.isError && <p className="text-sm text-destructive">Couldn&apos;t load people.</p>}

      {waiting.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              Waiting for approval <Badge>{waiting.length}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col divide-y">
            {waiting.map((u) => (
              <Row key={u.id} u={u} busy={change.isPending} onApprove={() => setApproving(u)} onChange={run(u.id)} />
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Everyone</CardTitle></CardHeader>
        <CardContent className="flex flex-col divide-y">
          {!people.isLoading && rest.length === 0 && <p className="py-3 text-sm text-muted-foreground">Nobody else yet.</p>}
          {rest.map((u) => (
            <Row key={u.id} u={u} busy={change.isPending} onApprove={() => setApproving(u)} onChange={run(u.id)} />
          ))}
        </CardContent>
      </Card>

      <ApproveDialog
        person={approving}
        workspaces={workspaces.data?.workspaces ?? []}
        homeWorkspaceId={workspaces.data?.homeWorkspaceId ?? null}
        busy={change.isPending}
        onClose={() => setApproving(null)}
        onApprove={(choice: ApproveChoice) => approving && change.mutate({ id: approving.id, action: "approve", ...choice })}
        onDecline={() => approving && change.mutate({ id: approving.id, action: "disable" })}
      />
    </div>
  );
}
