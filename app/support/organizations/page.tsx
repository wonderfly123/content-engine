"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { DisableOrganizationDialog } from "@/components/support/disable-organization-dialog";
import { groupBrandsByOrganization } from "@/components/support/brand-connections";
import { OrganizationRow } from "@/components/support/organization-row";
import { requestOrganizations, type OrganizationPatch } from "@/components/support/organizations-api";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { SupportWorkspace } from "@/app/api/support/workspaces/route";
import type { SupportBrand } from "@/app/api/support/connections/route";
import type { ConnectionStatus } from "@/lib/connections/check";

/** Support > Organizations: every organization, with View as, Disable / Enable and its storage limit. */
export default function OrganizationsPage() {
  const qc = useQueryClient();
  const key = ["support-organizations"];
  const [search, setSearch] = useState("");
  const [disabling, setDisabling] = useState<SupportWorkspace | null>(null);
  const { data, isLoading, error } = useQuery({ queryKey: key, queryFn: () => requestOrganizations() });
  const social = useQuery({
    queryKey: ["support-connections"],
    queryFn: async () => {
      const res = await fetch("/api/support/connections", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as { connections: ConnectionStatus[]; brands: SupportBrand[] };
    },
    refetchInterval: 60_000,
  });
  const brandsByOrganization = useMemo(() => (social.data ? groupBrandsByOrganization(social.data.brands, social.data.connections) : null), [social.data]);
  const save = useMutation({
    mutationFn: (patch: OrganizationPatch) => requestOrganizations(patch),
    onSuccess: (workspaces) => {
      qc.setQueryData(key, workspaces);
      qc.invalidateQueries({ queryKey: ["support-workspaces-claude"] });
      setDisabling(null);
      toast.success("Saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data ?? []).filter((w) => !q || w.name.toLowerCase().includes(q));
  }, [data, search]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Organizations</h2>
          <p className="text-sm text-muted-foreground">
            Disabling an organization pauses it: its people see &quot;This organization is paused&quot; and reach nothing until you enable it again. The storage limit is in GB; leave it empty for the default. Click an organization&apos;s brand count to see which brands have Instagram or Facebook connected.
          </p>
        </div>
        <Input aria-label="Search organizations by name" className="w-64" placeholder="Search by name" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="text-sm text-destructive">{(error as Error).message}</p>}
      {data && shown.length === 0 && <p className="text-sm text-muted-foreground">{data.length === 0 ? "No organizations yet." : "No organization matches that name."}</p>}
      {shown.length > 0 && (
        <Card>
          <CardContent className="overflow-x-auto pt-4">
            <table className="w-full text-left text-sm">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Organization</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  <th className="py-2 pr-4 font-medium">People</th>
                  <th className="py-2 pr-4 font-medium">Brands</th>
                  <th className="py-2 pr-4 font-medium">Storage</th>
                  <th className="py-2 pr-4 font-medium">Created</th>
                  <th className="py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((org) => (
                  <OrganizationRow
                    key={org.id}
                    org={org}
                    busy={save.isPending}
                    brands={brandsByOrganization ? (brandsByOrganization.get(org.id) ?? []) : undefined}
                    onDisable={setDisabling}
                    onEnable={(o) => save.mutate({ id: o.id, status: "active" })}
                    onSetLimit={(o, limitGb) => save.mutate({ id: o.id, storageLimitGb: limitGb })}
                  />
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
      <DisableOrganizationDialog
        organization={disabling ? { id: disabling.id, name: disabling.name, people: disabling.people } : null}
        busy={save.isPending}
        onClose={() => setDisabling(null)}
        onDisable={() => disabling && save.mutate({ id: disabling.id, status: "disabled" })}
      />
    </div>
  );
}
