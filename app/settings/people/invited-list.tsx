"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ROLE_LABEL, type OrganizationRole } from "@/lib/auth/roles";

export interface Invite {
  id: string;
  email: string;
  /** The role they join with. */
  role: OrganizationRole;
  /** null means every brand. */
  brandIds: string[] | null;
  createdAt: string;
  lastSentAt: string;
}

/** What the invite routes answer about the email (see lib/auth/invite-send.ts). */
export interface SendOutcome {
  emailSent?: boolean;
  emailProblem?: string;
  signInLink?: string;
}

/** An invitation whose email did not go out: the link the admin can pass on by hand. */
export interface Unsent {
  email: string;
  link: string;
  problem: string;
}

const sent = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the link is shown as text to select.
    }
  };
  return (
    <Button size="sm" variant="outline" onClick={copy}>
      {copied ? <Check className="mr-1.5 h-4 w-4" aria-hidden /> : <Copy className="mr-1.5 h-4 w-4" aria-hidden />}
      {copied ? "Copied" : "Copy link"}
    </Button>
  );
}

interface Props {
  invites: Invite[];
  brandsOf: (brandIds: string[] | null) => string;
  busy: boolean;
  unsent: Unsent | null;
  onResend: (id: string) => void;
  onCancel: (id: string) => void;
  onDismissUnsent: () => void;
}

/** "Invited, not signed in yet": open invitations with Resend and Cancel, and the sign-in link when an email did not go. */
export function InvitedList({ invites, brandsOf, busy, unsent, onResend, onCancel, onDismissUnsent }: Props) {
  if (invites.length === 0 && !unsent) return null;
  return (
    <div className="mt-6 space-y-2">
      <h3 className="text-sm font-medium">Invited, not signed in yet</h3>
      {unsent && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 p-3 text-sm">
          <p className="min-w-0">
            The email to <span className="font-medium">{unsent.email}</span> could not be sent. {unsent.problem} Send them this link yourself:{" "}
            <span className="break-all select-all">{unsent.link}</span>
          </p>
          <div className="flex gap-2">
            <CopyLink link={unsent.link} />
            <Button size="sm" variant="ghost" onClick={onDismissUnsent}>
              Dismiss
            </Button>
          </div>
        </div>
      )}
      <ul className="divide-y">
        {invites.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 space-y-0.5">
              <p className="truncate text-sm font-medium">{i.email}</p>
              <p className="text-xs text-muted-foreground">
                {ROLE_LABEL[i.role]} · {brandsOf(i.brandIds)} · Sent {sent(i.lastSentAt)}
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => onResend(i.id)}>
                Resend
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => onCancel(i.id)}>
                Cancel
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">They join when they sign in with Google using that address.</p>
    </div>
  );
}
