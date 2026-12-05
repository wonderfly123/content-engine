import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SpendServiceRow } from "@/components/support/spend-service-row";
import { usd } from "@/components/support/spend-api";
import type { ServiceSpend } from "@/lib/support/spend";

interface Props {
  data: ServiceSpend;
  busy: boolean;
  onSave: (service: string, amountUsd: number, note: string | null) => void;
}

/** Spend > By service: the eight services, measured ones counted by the app, the rest typed in. */
export function SpendServicesTable({ data, busy, onSave }: Props) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">By service</CardTitle>
        <p className="text-sm text-muted-foreground">Type what each entered service cost this month from its bill, with a note if you like, and save it.</p>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-2 pr-4 font-medium">Service</th>
              <th className="py-2 pr-4 font-medium">Source</th>
              <th className="py-2 pr-4 text-right font-medium">Cost</th>
              <th className="py-2 pr-4 font-medium">Note</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              // Keyed by month, service and saved figure so the inputs show the saved values after a save or a month change.
              <SpendServiceRow key={`${data.month}|${row.service}|${row.amountUsd}|${row.note}`} row={row} busy={busy} onSave={onSave} />
            ))}
            <tr className="border-t-2 font-medium">
              <td className="py-2 pr-4" colSpan={2}>All services</td>
              <td className="py-2 pr-4 text-right tabular-nums">{usd(data.totalUsd)}</td>
              <td colSpan={2} />
            </tr>
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
