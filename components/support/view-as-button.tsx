"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** Opens one organization read-only as Nekter Support (the view is logged and lasts an hour), then goes to its dashboard. */
export function ViewAsButton({ workspaceId, name }: { workspaceId: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    const res = await fetch("/api/support/view", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workspaceId }) }).catch(() => null);
    if (!res?.ok) {
      setBusy(false);
      toast.error(`Could not open ${name}.`);
      return;
    }
    router.push("/dashboard");
    router.refresh();
  }
  return (
    <Button size="sm" variant="outline" onClick={start} disabled={busy}>
      View as
    </Button>
  );
}
