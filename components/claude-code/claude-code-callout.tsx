"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Terminal, X } from "lucide-react";
import { Button } from "@/components/ui/button";

export const CALLOUT_DISMISSED_KEY = "nekter:claude-code-callout-dismissed";

/** Dashboard banner pointing at the Claude connector setup page. Hidden for good once dismissed (remembered in this browser only). */
export function ClaudeCodeCallout() {
  // null until the stored value has been read, so it never flashes for someone who dismissed it.
  const [dismissed, setDismissed] = useState<boolean | null>(null);

  useEffect(() => {
    let stored = false;
    try {
      stored = window.localStorage.getItem(CALLOUT_DISMISSED_KEY) === "1";
    } catch {
      // Storage blocked: show the banner each visit.
    }
    setDismissed(stored);
  }, []);

  if (dismissed !== false) return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(CALLOUT_DISMISSED_KEY, "1");
    } catch {
      // Not remembered, but it still goes away for this visit.
    }
    setDismissed(true);
  };

  return (
    <div className="flex items-start gap-4 rounded-lg border border-primary/30 bg-primary/5 p-4">
      <Terminal className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-semibold">Set up the Claude connector to make your first video</p>
        <p className="text-sm text-muted-foreground">It takes about five minutes, and Claude walks you through the first one.</p>
        <div className="pt-2">
          <Button asChild size="sm">
            <Link href="/claude-code">Set up the Claude connector</Link>
          </Button>
        </div>
      </div>
      <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={dismiss} aria-label="Dismiss the Claude connector setup banner">
        <X className="h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}
