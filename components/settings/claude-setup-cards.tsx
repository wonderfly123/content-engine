"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { setupPrompt } from "@/lib/mcp/setup-prompt";

/** A block of text with a button that copies all of it. */
export function CopyBlock({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success("Copied");
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Couldn't copy. Select the text and copy it by hand.");
    }
  };
  return (
    <div className="relative">
      <pre aria-label={label} className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 pr-12 font-mono text-xs leading-relaxed">
        {value}
      </pre>
      <Button type="button" variant="outline" size="sm" className="absolute right-2 top-2" onClick={copy} aria-label={`Copy ${label}`}>
        {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
      </Button>
    </div>
  );
}

/** The one block that sets Claude Code up: the connector, the video-editing skill and its tools. */
export function SetupClaudeCodeCard({ appHost }: { appHost: string }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Set up Claude Code</CardTitle>
        <p className="text-sm text-muted-foreground">Paste it into Claude Code. It will ask you to sign in, then paste it once more to finish.</p>
      </CardHeader>
      <CardContent>
        <CopyBlock label="Claude Code setup message" value={setupPrompt(appHost)} />
      </CardContent>
    </Card>
  );
}

/** The other way in: the Claude app, which gets the tools but cannot edit video. `children` is the connector address line. */
export function ClaudeAppCard({ children }: { children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Claude app (claude.ai or desktop)</CardTitle>
        <p className="text-xs text-muted-foreground">
          Settings → Connectors → Add custom connector → paste this address. The app gets every tool the switches allow, but video editing
          needs Claude Code.
        </p>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
