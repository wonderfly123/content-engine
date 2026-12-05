"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** Ends the Support view, then goes back to the Support area. */
export function StopViewingButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function stop() {
    setBusy(true);
    const res = await fetch("/api/support/view", { method: "DELETE" }).catch(() => null);
    if (!res?.ok) {
      setBusy(false);
      toast.error("Could not stop viewing. Try again.");
      return;
    }
    router.push("/support");
    router.refresh();
  }
  return (
    <Button size="sm" variant="secondary" onClick={stop} disabled={busy}>
      Stop viewing
    </Button>
  );
}
