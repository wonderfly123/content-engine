"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { ClaudeAccessSwitches } from "@/components/settings/claude-access-switches";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { McpAccess, McpFeature, McpLevel } from "@/lib/mcp/access";

interface Loaded {
  access: McpAccess;
  canEdit: boolean;
}

async function request(patch?: Partial<McpAccess>): Promise<Loaded> {
  const res = await fetch(
    "/api/workspace/mcp-access",
    patch ? { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) } : { cache: "no-store" },
  );
  const json = (await res.json().catch(() => ({}))) as Partial<Loaded> & { error?: string };
  if (!res.ok || !json.access) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as Loaded;
}

/** A line of text with a button that copies it. */
function CopyLine({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Couldn't copy. Select the text and copy it by hand.");
    }
  };
  return (
    <div className="flex items-center gap-2">
      <code aria-label={label} className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md border bg-muted/40 px-3 py-2 text-sm">
        {value}
      </code>
      <Button type="button" variant="outline" size="sm" onClick={copy} aria-label={`Copy ${label}`}>
        {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
      </Button>
    </div>
  );
}

/** Settings > Claude: the connector's address, and what Claude may do in this workspace. */
export function ClaudeSettings({ connectorUrl }: { connectorUrl: string }) {
  const qc = useQueryClient();
  const key = ["workspace-mcp-access"];
  const { data, isLoading, isError } = useQuery({ queryKey: key, queryFn: () => request() });
  const save = useMutation({
    mutationFn: (patch: Partial<McpAccess>) => request(patch),
    onSuccess: (loaded) => {
      qc.setQueryData(key, loaded);
      toast.success("Saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const change = (feature: McpFeature, level: McpLevel) => save.mutate({ [feature]: level });
  // Show the choice straight away while it saves.
  const shown = data && save.isPending && save.variables ? { ...data.access, ...save.variables } : data?.access;

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Connect Claude</CardTitle>
          <p className="text-sm text-muted-foreground">Add this as a custom connector in Claude, or run the command below in Claude Code.</p>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <CopyLine label="connector address" value={connectorUrl} />
          <CopyLine label="Claude Code command" value={`claude mcp add --transport http nekter ${connectorUrl}`} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">What Claude can do</CardTitle>
          <p className="text-sm text-muted-foreground">
            Claude acts as the person who connected it, inside these limits. Read lets it look; Write lets it change things too; Off turns
            the feature away. The limits apply to everything in this workspace.
            {data && !data.canEdit && " Only the workspace owner can change them."}
          </p>
        </CardHeader>
        <CardContent>
          {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
          {isError && <p className="text-sm text-muted-foreground">Couldn&apos;t load these settings. Try again in a moment.</p>}
          {data && shown && <ClaudeAccessSwitches value={shown} onChange={change} disabled={!data.canEdit || save.isPending} />}
        </CardContent>
      </Card>
    </div>
  );
}
