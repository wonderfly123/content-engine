"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApproveDialog } from "@/components/admin/approve-dialog";
import { DeletePersonDialog } from "@/components/admin/delete-person-dialog";
import { fetchPeople, fetchWorkspaces, patchPeople, PEOPLE_KEY, WORKSPACES_KEY, type ApproveChoice } from "@/components/admin/people-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { AdminUser } from "@/app/api/admin/users/route";

const STATUS_LABEL: Record<AdminUser["status"], string> = { waiting: "Waiting for approval", pending: "Not set up yet", active: "Active", disabled: "Disabled" };
const METHOD: Record<string, string> = { google: "Google", email: "Email" };

function Row({ u, busy, onApprove, onDelete, onChange }: { u: AdminUser; busy: boolean; onApprove: () => void; onDelete: () => void; onChange: (action: "disable" | "make_admin" | "make_user") => void }) {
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
        {u.status === "disabled" && !u.isYou && <Button size="sm" variant="ghost" className="text-destructive" onClick={onDelete} disabled={busy}>Delete</Button>}
        {u.status === "active" && !u.isYou && u.role === "user" && <Button size="sm" variant="outline" onClick={() => onChange("make_admin")} disabled={busy}>Make admin</Button>}
        {u.status === "active" && !u.isYou && u.role === "admin" && <Button size="sm" variant="outline" onClick={() => onChange("make_user")} disabled={busy}>Remove admin</Button>}
        {(u.status === "active" || u.status === "pending") && !u.isYou && <Button size="sm" variant="ghost" onClick={() => onChange("disable")} disabled={busy}>Disable</Button>}
      </div>
    </div>
  );
}

/** Admin: everyone who signed in. Make someone admin, disable them, re-enable them (which picks their role and where they work), or delete someone who is disabled. */
export default function AdminPeoplePage() {
  const qc = useQueryClient();
  const people = useQuery({ queryKey: PEOPLE_KEY, queryFn: fetchPeople, refetchInterval: 60_000 });
  const workspaces = useQuery({ queryKey: WORKSPACES_KEY, queryFn: fetchWorkspaces });
  const [approving, setApproving] = useState<AdminUser | null>(null);
  const [deleting, setDeleting] = useState<AdminUser | null>(null);

  const change = useMutation({
    mutationFn: patchPeople,
    onSuccess: (users, v) => {
      qc.setQueryData(PEOPLE_KEY, users);
      // A new workspace or member changes the workspace list too.
      qc.invalidateQueries({ queryKey: WORKSPACES_KEY });
      setApproving(null);
      setDeleting(null);
      toast.success(v.action === "approve" ? "Approved" : v.action === "disable" ? "Declined" : v.action === "delete" ? "Deleted" : "Updated");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const rows = people.data ?? [];
  const run = (id: string) => (action: "disable" | "make_admin" | "make_user") => change.mutate({ id, action });

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">People</h2>
        <p className="text-sm text-muted-foreground">Everyone who has signed in. Changes can take up to an hour to reach someone already signed in.</p>
      </div>
      {people.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {people.isError && <p className="text-sm text-destructive">Couldn&apos;t load people.</p>}

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Everyone</CardTitle></CardHeader>
        <CardContent className="flex flex-col divide-y">
          {!people.isLoading && rows.length === 0 && <p className="py-3 text-sm text-muted-foreground">Nobody yet.</p>}
          {rows.map((u) => (
            <Row key={u.id} u={u} busy={change.isPending} onApprove={() => setApproving(u)} onDelete={() => setDeleting(u)} onChange={run(u.id)} />
          ))}
        </CardContent>
      </Card>

      <DeletePersonDialog person={deleting} busy={change.isPending} onClose={() => setDeleting(null)} onDelete={() => deleting && change.mutate({ id: deleting.id, action: "delete" })} />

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
