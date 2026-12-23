"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ClaudeAccessSwitches } from "@/components/settings/claude-access-switches";
import { ViewAsButton } from "@/components/support/view-as-button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SupportWorkspace } from "@/app/api/support/workspaces/route";
import type { McpAccess } from "@/lib/mcp/access";

async function request(patch?: { id: string; mcpAccess: Partial<McpAccess> }): Promise<SupportWorkspace[]> {
  const res = await fetch(
    "/api/support/workspaces",
    patch ? { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) } : { cache: "no-store" },
  );
  const json = (await res.json().catch(() => ({}))) as { workspaces?: SupportWorkspace[]; error?: string };
  if (!res.ok || !json.workspaces) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json.workspaces;
}

/** Support > Claude connector: what Claude may do in each organization (an Organization admin sets the same switches on the Claude Code page). */
export default function ClaudeConnectorPage() {
  const qc = useQueryClient();
  const key = ["support-workspaces-claude"];
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => request() });
  const save = useMutation({
    mutationFn: (patch: { id: string; mcpAccess: Partial<McpAccess> }) => request(patch),
    onSuccess: (workspaces) => {
      qc.setQueryData(key, workspaces);
      toast.success("Saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">Claude connector by organization</h2>
        <p className="text-sm text-muted-foreground">What the Claude connector may do in each organization. Every feature starts on Read, except Posting, which starts Off.</p>
      </div>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {data?.map((w) => (
        <Card key={w.id}>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-3">
              <CardTitle className="text-base">{w.name}</CardTitle>
              <ViewAsButton workspaceId={w.id} name={w.name} />
            </div>
            <p className="text-xs text-muted-foreground">{w.members.map((m) => m.email).join(", ")}</p>
          </CardHeader>
          <CardContent>
            <ClaudeAccessSwitches
              label={`Claude access for ${w.name}`}
              value={w.mcpAccess}
              disabled={save.isPending}
              onChange={(feature, level) => save.mutate({ id: w.id, mcpAccess: { [feature]: level } })}
            />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
