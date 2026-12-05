"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usd } from "@/components/support/spend-api";
import type { ServiceSpendRow } from "@/lib/support/spend";

interface Props {
  row: ServiceSpendRow;
  busy: boolean;
  onSave: (service: string, amountUsd: number, note: string | null) => void;
}

/** One service on Spend > By service. Measured rows are read only; entered rows take an amount and a note. */
export function SpendServiceRow({ row, busy, onSave }: Props) {
  const savedAmount = row.amountUsd === null ? "" : row.amountUsd.toFixed(2);
  const savedNote = row.note ?? "";
  const [amount, setAmount] = useState(savedAmount);
  const [note, setNote] = useState(savedNote);
  const parsed = amount.trim() === "" ? Number.NaN : Number(amount.replace(/^\$/, ""));
  const valid = Number.isFinite(parsed) && parsed >= 0;
  const changed = amount.trim() !== savedAmount || note.trim() !== savedNote;
  const measured = row.source === "measured";
  return (
    <tr className="border-t align-top">
      <td className="py-2 pr-4 font-medium">{row.service}</td>
      <td className="py-2 pr-4">
        <Badge variant={measured ? "secondary" : "outline"}>{measured ? "measured" : "entered"}</Badge>
      </td>
      {measured ? (
        <>
          <td className="py-2 pr-4 text-right tabular-nums">{usd(row.amountUsd ?? 0)}</td>
          <td className="py-2 text-muted-foreground" colSpan={2}>Counted from the app&apos;s own records.</td>
        </>
      ) : (
        <>
          <td className="py-2 pr-4 text-right">
            <Input
              aria-label={`${row.service} cost in US dollars`}
              className="ml-auto h-8 w-28 text-right tabular-nums"
              inputMode="decimal"
              placeholder="Not entered"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              aria-invalid={amount.trim() !== "" && !valid}
            />
          </td>
          <td className="py-2 pr-4">
            <Input aria-label={`Note for ${row.service}`} className="h-8" maxLength={500} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          </td>
          <td className="py-2">
            <Button size="sm" variant="outline" disabled={busy || !valid || !changed} onClick={() => onSave(row.service, parsed, note.trim() || null)}>
              Save
            </Button>
          </td>
        </>
      )}
    </tr>
  );
}
