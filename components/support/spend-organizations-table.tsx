import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { usd } from "@/components/support/spend-api";
import type { OrganizationSpend } from "@/lib/support/spend";

const gbText = (n: number): string => (n < 0.1 && n > 0 ? "<0.1" : n.toFixed(1));

/** Spend > By organization: AI on Nekter's key, storage, cloud editor, and the total, highest first, with a totals row. */
export function SpendOrganizationsTable({ data, r2UsdPerGbMonth }: { data: OrganizationSpend; r2UsdPerGbMonth: number }) {
  const t = data.totals;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">By organization</CardTitle>
        <p className="text-sm text-muted-foreground">
          AI is what the organization spent on Nekter&apos;s key in the month. Storage is what it holds now, priced at ${r2UsdPerGbMonth} per GB a month. Cloud editor is the cost the editor measured for jobs started in the month.
        </p>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-2 pr-4 font-medium">Organization</th>
              <th className="py-2 pr-4 text-right font-medium">AI on Nekter&apos;s key</th>
              <th className="py-2 pr-4 text-right font-medium">Storage now</th>
              <th className="py-2 pr-4 text-right font-medium">Storage cost</th>
              <th className="py-2 pr-4 text-right font-medium">Cloud editor</th>
              <th className="py-2 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.workspaceId} className="border-t tabular-nums">
                <td className="py-2 pr-4 font-sans">{r.name}</td>
                <td className="py-2 pr-4 text-right">{usd(r.aiUsd)}</td>
                <td className="py-2 pr-4 text-right">{gbText(r.storageGb)} GB</td>
                <td className="py-2 pr-4 text-right">{usd(r.storageUsd)}</td>
                <td className="py-2 pr-4 text-right">{usd(r.editorUsd)}</td>
                <td className="py-2 text-right font-medium">{usd(r.totalUsd)}</td>
              </tr>
            ))}
            {data.rows.length === 0 && (
              <tr className="border-t">
                <td className="py-3 text-muted-foreground" colSpan={6}>No organizations yet.</td>
              </tr>
            )}
            <tr className="border-t-2 font-medium tabular-nums">
              <td className="py-2 pr-4 font-sans">All organizations</td>
              <td className="py-2 pr-4 text-right">{usd(t.aiUsd)}</td>
              <td className="py-2 pr-4 text-right">{gbText(t.storageGb)} GB</td>
              <td className="py-2 pr-4 text-right">{usd(t.storageUsd)}</td>
              <td className="py-2 pr-4 text-right">{usd(t.editorUsd)}</td>
              <td className="py-2 text-right">{usd(t.totalUsd)}</td>
            </tr>
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
