"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BrandAccessDialog, type BrandChoice } from "./brand-access-dialog";
import { InvitedList, type Invite, type SendOutcome, type Unsent } from "./invited-list";
import { ROLE_LABEL, type OrganizationRole } from "@/lib/auth/roles";

interface Member {
  userId: string;
  email: string | null;
  role: OrganizationRole;
  brandIds: string[] | null;
  createdAt: string;
  you: boolean;
}

interface Loaded {
  members: Member[];
  invites: Invite[];
  brands: BrandChoice[];
}

/** What POST /api/workspace/members answers: someone added at once, or an invitation saved. */
type AddResult = ({ result: "added" } | ({ result: "invited"; invite: Invite; resent: boolean } & SendOutcome)) & { error?: string };

const KEY = ["workspace-members"];

async function send(url: string, method: string, body?: unknown): Promise<unknown> {
  const res = await fetch(url, {
    method,
    cache: "no-store",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

const INVITES = "/api/workspace/members/invites";
const memberUrl = (userId: string) => `/api/workspace/members/${encodeURIComponent(userId)}`;
const nameOf = (m: Member) => m.email ?? `Person ${m.userId.slice(0, 8)}`;
const added = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

type Open = { kind: "add" } | { kind: "edit"; member: Member } | { kind: "remove"; member: Member } | null;

/** Settings > Team (organization admin only): who is in the organization, their role and which brands each person reaches. */
export function PeopleSettings() {
  const qc = useQueryClient();
  const { data, isLoading, isError } = useQuery({ queryKey: KEY, queryFn: () => send("/api/workspace/members", "GET") as Promise<Loaded> });
  const [open, setOpen] = useState<Open>(null);
  const [error, setError] = useState<string | null>(null);
  const [unsent, setUnsent] = useState<Unsent | null>(null);

  const close = () => {
    setOpen(null);
    setError(null);
  };
  const done = (message: string) => {
    void qc.invalidateQueries({ queryKey: KEY });
    toast.success(message);
    close();
  };
  /** Says what an invite email did: sent, held back (one went out a moment ago) or could not be sent (show the link). */
  const reportInvite = (email: string, r: SendOutcome, verb: "Invite sent to" | "Invite resent to") => {
    if (r.emailSent === false && r.signInLink) {
      setUnsent({ email, link: r.signInLink, problem: r.emailProblem ?? "" });
      return "The invite is saved, but the email could not be sent.";
    }
    return r.emailSent === undefined ? `Invite for ${email} updated.` : `${verb} ${email}`;
  };
  const add = useMutation({
    mutationFn: (input: { email: string; role: OrganizationRole; brandIds: string[] | null }) => send("/api/workspace/members", "POST", input) as Promise<AddResult>,
    onSuccess: (r, input) => done(r.result === "invited" ? reportInvite(r.invite.email || input.email, r, "Invite sent to") : "Added"),
    onError: (e) => setError((e as Error).message),
  });
  const resend = useMutation({
    mutationFn: (invite: Invite) => send(`${INVITES}/${invite.id}/resend`, "POST") as Promise<SendOutcome>,
    onSuccess: (r, invite) => {
      void qc.invalidateQueries({ queryKey: KEY });
      toast.success(reportInvite(invite.email, r, "Invite resent to"));
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const cancel = useMutation({
    mutationFn: (invite: Invite) => send(`${INVITES}/${invite.id}`, "DELETE"),
    onSuccess: (_r, invite) => {
      void qc.invalidateQueries({ queryKey: KEY });
      setUnsent((u) => (u?.email === invite.email ? null : u));
      toast.success("Invite cancelled");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const edit = useMutation({
    mutationFn: (input: { userId: string; role: OrganizationRole; brandIds: string[] | null }) =>
      send(memberUrl(input.userId), "PATCH", input.role === "organization_admin" ? { role: input.role } : { role: input.role, brandIds: input.brandIds }),
    onSuccess: () => done("Saved"),
    onError: (e) => setError((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => send(memberUrl(userId), "DELETE"),
    onSuccess: () => done("Removed"),
    onError: (e) => setError((e as Error).message),
  });

  const brandNames = new Map((data?.brands ?? []).map((b) => [b.id, b.name]));
  const brandList = (ids: string[] | null) => (ids === null ? "All brands" : ids.map((id) => brandNames.get(id) ?? "A removed brand").join(", "));
  const brandsOf = (m: Member) => brandList(m.brandIds);

  return (
    <Card className="max-w-3xl">
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>Team</CardTitle>
          <CardDescription>Everyone but an organization admin only reaches the brands you give them.</CardDescription>
        </div>
        <Button size="sm" onClick={() => setOpen({ kind: "add" })} disabled={!data}>
          Add person
        </Button>
      </CardHeader>
      <CardContent>
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {isError && <p className="text-sm text-muted-foreground">Couldn&apos;t load people. Try again in a moment.</p>}
        {data && (
          <ul className="divide-y">
            {data.members.map((m) => (
              <li key={m.userId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 space-y-0.5">
                  <p className="truncate text-sm font-medium">
                    {nameOf(m)}
                    {m.you && <span className="font-normal text-muted-foreground"> (you)</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {ROLE_LABEL[m.role]} · {brandsOf(m)} · Added {added(m.createdAt)}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "edit", member: m })}>
                    Role and brands
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "remove", member: m })}>
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {data && (
          <InvitedList
            invites={data.invites}
            brandsOf={brandList}
            busy={resend.isPending || cancel.isPending}
            unsent={unsent}
            onResend={(id) => resend.mutate(data.invites.find((i) => i.id === id)!)}
            onCancel={(id) => cancel.mutate(data.invites.find((i) => i.id === id)!)}
            onDismissUnsent={() => setUnsent(null)}
          />
        )}
      </CardContent>

      {open?.kind === "add" && data && (
        <BrandAccessDialog mode="add" brands={data.brands} initial={[]} busy={add.isPending} error={error} onClose={close} onSave={(input) => add.mutate(input)} />
      )}
      {open?.kind === "edit" && data && (
        <BrandAccessDialog
          mode="edit"
          who={nameOf(open.member)}
          brands={data.brands}
          initial={open.member.brandIds}
          initialRole={open.member.role}
          busy={edit.isPending}
          error={error}
          onClose={close}
          onSave={({ role, brandIds }) => edit.mutate({ userId: open.member.userId, role, brandIds })}
        />
      )}
      {open?.kind === "remove" && (
        <Dialog open onOpenChange={(o) => !o && !remove.isPending && close()}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Remove {nameOf(open.member)}?</DialogTitle>
              <DialogDescription>They lose access to this organization&apos;s brands straight away. What they made stays.</DialogDescription>
            </DialogHeader>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={remove.isPending} onClick={close}>
                Cancel
              </Button>
              <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(open.member.userId)}>
                {remove.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
                Remove
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  );
}
