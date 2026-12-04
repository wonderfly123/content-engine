"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ClaudeSetupSlides } from "@/components/settings/claude-setup-slides";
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

/** Step 1 and Step 2 of the Claude Code setup: open Claude Code in its own folder, then paste the message. */
export function SetupClaudeCodeCard({ appHost, skillUrl }: { appHost: string; skillUrl: string | null }) {
  return (
    <>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Step 1: Open Claude Code in its own folder</CardTitle>
          <p className="text-sm text-muted-foreground">Download Claude Desktop if you do not have it yet, and sign in. Then follow these steps.</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button asChild variant="outline" size="sm">
            <a href="https://claude.com/download" target="_blank" rel="noreferrer">
              Download Claude Desktop
            </a>
          </Button>
          <ClaudeSetupSlides />
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Step 2: Paste this into the new session</CardTitle>
          <p className="text-sm text-muted-foreground">
            Copy this message and paste it into the session you just opened. Claude connects, signs you in (you press Approve once in your
            browser) and installs the video skill. Then you open a new chat and type &ldquo;make a Nekter video&rdquo;, and Claude walks you
            through your first one.
          </p>
        </CardHeader>
        <CardContent className="space-y-2">
          <CopyBlock label="Claude Code setup message" value={setupPrompt(appHost, skillUrl)} />
          <p className="text-xs text-muted-foreground">This message is made for you and works for a day. Reload this page for a fresh one.</p>
        </CardContent>
      </Card>
    </>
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
