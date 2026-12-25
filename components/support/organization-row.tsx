"use client";

import { Fragment, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BrandChatsSwitch } from "@/components/support/brand-chats-switch";
import type { OrganizationBrand } from "@/components/support/brand-connections";
import { ViewAsButton } from "@/components/support/view-as-button";
import { gb } from "@/components/support/organizations-api";
import type { SupportWorkspace } from "@/app/api/support/workspaces/route";

interface Props {
  org: SupportWorkspace;
  busy: boolean;
  onDisable: (org: SupportWorkspace) => void;
  onEnable: (org: SupportWorkspace) => void;
  onSetLimit: (org: SupportWorkspace, gb: number | null) => void;
  /** The organization's brands with their social connections; undefined while loading. */
  brands?: OrganizationBrand[];
}

const SOCIAL_LABEL = { connected: "Connected", needs_reconnecting: "Needs reconnecting", none: "Nothing connected" } as const;
const CHANNEL_LABEL: Record<string, string> = { instagram: "Instagram", facebook: "Facebook" };

/** One organization on Support > Organizations: its figures and its actions. */
export function OrganizationRow({ org, busy, onDisable, onEnable, onSetLimit, brands }: Props) {
  const current = org.customLimit ? String(Math.round(org.storageLimitBytes / 1024 ** 3)) : "";
  const [limit, setLimit] = useState(current);
  const parsed = limit.trim() === "" ? null : Number(limit);
  const valid = parsed === null || (Number.isInteger(parsed) && parsed >= 1 && parsed <= 10000);
  const changed = limit.trim() !== current;
  const [open, setOpen] = useState(false);
  const needsAttention = (brands ?? []).some((b) => b.state === "needs_reconnecting");
  return (
    <Fragment>
    <tr className="border-t align-top">
      <td className="py-3 pr-4">
        <p className="font-medium">{org.name}</p>
        {org.isYours && <p className="text-xs text-muted-foreground">You belong to this one</p>}
      </td>
      <td className="py-3 pr-4">
        <Badge variant={org.status === "active" ? "secondary" : "destructive"}>{org.status === "active" ? "Active" : "Disabled"}</Badge>
      </td>
      <td className="py-3 pr-4 tabular-nums">{org.people}</td>
      <td className="py-3 pr-4 tabular-nums">
        <button type="button" className="underline underline-offset-4" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {org.brands}
        </button>
        {needsAttention && <Badge variant="destructive" className="ml-2">Needs reconnecting</Badge>}
      </td>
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
    {open && (
      <tr>
        <td colSpan={7} className="pb-3 pr-4">
          <ul className="flex flex-col divide-y rounded-md border">
            {!brands && <li className="px-3 py-2 text-muted-foreground">Loading…</li>}
            {brands?.length === 0 && <li className="px-3 py-2 text-muted-foreground">No brands yet.</li>}
            {brands?.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <p className="font-medium">{b.name}</p>
                  {b.connections.map((c) => (
                    <p key={c.id} className="text-xs text-muted-foreground">
                      {CHANNEL_LABEL[c.channel] ?? c.channel}: {c.accountName ?? "account not checked yet"}
                      {c.status !== "connected" ? ` (${c.status})` : ""}
                      {c.lastCheckError ? <span className="text-destructive"> {c.lastCheckError}</span> : null}
                    </p>
                  ))}
                </div>
                <div className="flex items-center gap-4">
                  <BrandChatsSwitch brandId={b.id} brandName={b.name} enabled={b.chatsEnabled} />
                  <Badge
                    variant={b.state === "needs_reconnecting" ? "destructive" : "secondary"}
                    className={b.state === "connected" ? "bg-emerald-600 text-white hover:bg-emerald-600" : undefined}
                  >
                    {SOCIAL_LABEL[b.state]}
                  </Badge>
                </div>
              </li>
            ))}
          </ul>
        </td>
      </tr>
    )}
    </Fragment>
  );
}
