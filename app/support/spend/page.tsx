"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { SpendOrganizationsTable } from "@/components/support/spend-organizations-table";
import { loadSpend, saveServiceAmount, thisMonth } from "@/components/support/spend-api";
import { SpendServicesTable } from "@/components/support/spend-services-table";
import { Input } from "@/components/ui/input";

/** Support > Spend: what each organization and each service cost in a month. */
export default function SpendPage() {
  const qc = useQueryClient();
  const [month, setMonth] = useState(thisMonth);
  const { data, isLoading, error } = useQuery({ queryKey: ["support-spend", month], queryFn: () => loadSpend(month), enabled: /^\d{4}-\d{2}$/.test(month) });
  const save = useMutation({
    mutationFn: (v: { service: string; amountUsd: number; note: string | null }) => saveServiceAmount({ month, ...v }),
    onSuccess: (view) => {
      qc.setQueryData(["support-spend", month], view);
      toast.success("Saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-3xl">
          <h2 className="text-lg font-semibold tracking-tight">Spend</h2>
          <p className="text-sm text-muted-foreground">
            &quot;Measured&quot; figures are the app&apos;s own count (what it recorded and what it stored), not the provider&apos;s bill. &quot;Entered&quot; figures are typed in by Nekter Support from the provider&apos;s bill.
          </p>
        </div>
        <Input aria-label="Month" type="month" className="w-44" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
      </div>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="text-sm text-destructive">{(error as Error).message}</p>}
      {data && (
        <>
          <SpendOrganizationsTable data={data.organizations} r2UsdPerGbMonth={data.r2UsdPerGbMonth} />
          <SpendServicesTable data={data.services} busy={save.isPending} onSave={(service, amountUsd, note) => save.mutate({ service, amountUsd, note })} />
        </>
      )}
    </div>
  );
}
