"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ViewAsButton } from "@/components/support/view-as-button";
import { gb } from "@/components/support/organizations-api";
import type { SupportWorkspace } from "@/app/api/support/workspaces/route";

interface Props {
  org: SupportWorkspace;
  busy: boolean;
  onDisable: (org: SupportWorkspace) => void;
  onEnable: (org: SupportWorkspace) => void;
  onSetLimit: (org: SupportWorkspace, gb: number | null) => void;
}

/** One organization on Support > Organizations: its figures and its actions. */
export function OrganizationRow({ org, busy, onDisable, onEnable, onSetLimit }: Props) {
  const current = org.customLimit ? String(Math.round(org.storageLimitBytes / 1024 ** 3)) : "";
  const [limit, setLimit] = useState(current);
  const parsed = limit.trim() === "" ? null : Number(limit);
  const valid = parsed === null || (Number.isInteger(parsed) && parsed >= 1 && parsed <= 10000);
  const changed = limit.trim() !== current;
  return (
    <tr className="border-t align-top">
      <td className="py-3 pr-4">
        <p className="font-medium">{org.name}</p>
        {org.isYours && <p className="text-xs text-muted-foreground">You belong to this one</p>}
      </td>
      <td className="py-3 pr-4">
        <Badge variant={org.status === "active" ? "secondary" : "destructive"}>{org.status === "active" ? "Active" : "Disabled"}</Badge>
      </td>
      <td className="py-3 pr-4 tabular-nums">{org.people}</td>
      <td className="py-3 pr-4 tabular-nums">{org.brands}</td>
      <td className="py-3 pr-4 tabular-nums whitespace-nowrap">
        {gb(org.storageBytes)} of {gb(org.storageLimitBytes)} GB
        {!org.customLimit && <span className="block text-xs text-muted-foreground">default limit</span>}
      </td>
      <td className="py-3 pr-4 whitespace-nowrap">{new Date(org.createdAt).toLocaleDateString()}</td>
      <td className="py-3">
        <div className="flex flex-wrap items-center gap-2">
          <ViewAsButton workspaceId={org.id} name={org.name} />
          {org.status === "active" ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onDisable(org)}>Disable</Button>
          ) : (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onEnable(org)}>Enable</Button>
          )}
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid && changed) onSetLimit(org, parsed);
            }}
          >
            <Input
              aria-label={`Storage limit in GB for ${org.name}`}
              className="h-8 w-20"
              inputMode="numeric"
              placeholder="Default"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              aria-invalid={!valid}
            />
            <span className="text-xs text-muted-foreground">GB</span>
            <Button size="sm" variant="outline" type="submit" disabled={busy || !valid || !changed}>Set limit</Button>
          </form>
        </div>
      </td>
    </tr>
  );
}
