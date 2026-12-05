import { APPROVAL_NOTE } from "@/lib/auth/can";

/** Shown to an Editor where Approve or Schedule would be the natural next step. */
export function ApprovalNote({ className = "text-xs text-muted-foreground" }: { className?: string }) {
  return <p className={className}>{APPROVAL_NOTE}</p>;
}
