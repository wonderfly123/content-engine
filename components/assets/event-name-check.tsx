"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

type State = { kind: "idle" } | { kind: "checking" } | { kind: "suggestion"; name: string; reason: string } | { kind: "none" } | { kind: "failed" };

interface Props {
  brandId: string;
  name: string;
  onUse: (name: string) => void;
}

/** "Check name" for an event being edited: asks the name cleaner and offers its tidied name; nothing changes until the person picks. */
export function EventNameCheck({ brandId, name, onUse }: Props) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const typed = name.trim();

  async function check() {
    setState({ kind: "checking" });
    try {
      const res = await fetch("/api/assets/events/clean-name", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ brandId, name: typed }) });
      if (!res.ok) throw new Error("no suggestion");
      const s = (await res.json()) as { name: string; changed: boolean; reason: string };
      setState(s.changed && s.name && s.name !== typed ? { kind: "suggestion", name: s.name, reason: s.reason } : { kind: "none" });
    } catch {
      setState({ kind: "failed" });
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" size="sm" onClick={() => void check()} disabled={!typed || state.kind === "checking"}>
        {state.kind === "checking" ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : null} Check name
      </Button>
      {state.kind === "suggestion" && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-sky-500/50 bg-sky-500/10 px-3 py-2 text-sm">
          <span>
            Suggested: <strong>{state.name}</strong>
            {state.reason ? <span className="text-muted-foreground"> ({state.reason})</span> : null}
          </span>
          <Button type="button" size="sm" onClick={() => { onUse(state.name); setState({ kind: "idle" }); }}>
            Use suggestion
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setState({ kind: "idle" })}>
            Keep mine
          </Button>
        </div>
      )}
      {state.kind === "none" && <p role="status" className="text-xs text-muted-foreground">The name looks fine.</p>}
      {state.kind === "failed" && <p role="status" className="text-xs text-muted-foreground">Could not check the name. Try again.</p>}
    </div>
  );
}
