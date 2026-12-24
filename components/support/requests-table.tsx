"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SupportAccessRequest } from "@/app/api/support/access-requests/route";
import type { RequestDecision, RequestStatus } from "@/lib/auth/access-requests";
import { cn } from "@/lib/utils";

export const STATUS_LABEL: Record<RequestStatus, string> = { new: "New", approved: "Approved", joined: "Joined", declined: "Declined" };
const SOURCE_LABEL: Record<SupportAccessRequest["source"], string> = { google: "Google sign-in", form: "Email form" };
const COLUMNS = ["Name", "Email", "Instagram", "What for", "Source", "Requested", "Status"];

const Empty = () => <span className="text-muted-foreground">–</span>;

/** The reason, held to two lines until asked for. The button shows only when something is cut off. */
function Reason({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, open]);

  return (
    <div className="w-52 whitespace-normal break-words">
      <p ref={ref} className={cn("whitespace-pre-wrap", !open && "line-clamp-2")}>{text}</p>
      {(cut || open) && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="rounded-sm text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

function Row({ r, busy, onDecide }: { r: SupportAccessRequest; busy: boolean; onDecide: (action: RequestDecision) => void }) {
  return (
    <TableRow>
      <TableCell className="max-w-48 whitespace-normal break-words font-medium">{r.name || <Empty />}</TableCell>
      <TableCell>{r.email}</TableCell>
      <TableCell>
        {r.instagram ? (
          <a href={`https://www.instagram.com/${r.instagram}/`} target="_blank" rel="noopener noreferrer" className="rounded-sm underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            @{r.instagram}
          </a>
        ) : (
          <Empty />
        )}
      </TableCell>
      <TableCell>{r.reason ? <Reason text={r.reason} /> : <Empty />}</TableCell>
      <TableCell>{SOURCE_LABEL[r.source]}</TableCell>
      <TableCell className="tabular-nums">
        {new Date(r.createdAt).toLocaleDateString()}
        {r.requestCount > 1 && <div className="text-xs text-muted-foreground">asked {r.requestCount} times</div>}
      </TableCell>
      <TableCell>
        <Badge variant={r.status === "new" ? "default" : r.status === "declined" ? "outline" : "secondary"}>{STATUS_LABEL[r.status]}</Badge>
      </TableCell>
      <TableCell>
        <div className="flex justify-end gap-2">
          {r.status === "new" && (
            <>
              <Button size="sm" onClick={() => onDecide("approve")} disabled={busy}>Approve</Button>
              <Button size="sm" variant="ghost" onClick={() => onDecide("decline")} disabled={busy}>Decline</Button>
            </>
          )}
          {r.status === "approved" && <Button size="sm" variant="outline" onClick={() => onDecide("reopen")} disabled={busy}>Undo</Button>}
          {r.status === "declined" && <Button size="sm" variant="outline" onClick={() => onDecide("reopen")} disabled={busy}>Reopen</Button>}
        </div>
      </TableCell>
    </TableRow>
  );
}

export function RequestsTable({ rows, empty, busy, onDecide }: { rows: SupportAccessRequest[]; empty: string; busy: boolean; onDecide: (id: string, action: RequestDecision) => void }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          {COLUMNS.map((c) => (
            <TableHead key={c} scope="col" className="text-muted-foreground">{c}</TableHead>
          ))}
          <TableHead scope="col" className="text-right">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <Row key={r.id} r={r} busy={busy} onDecide={(action) => onDecide(r.id, action)} />
        ))}
        {rows.length === 0 && (
          <TableRow>
            <TableCell colSpan={COLUMNS.length + 1} className="py-3 text-muted-foreground">{empty}</TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}
