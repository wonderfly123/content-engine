"use client";

import { Monitor, Smartphone } from "lucide-react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Clapperboard, Film, Megaphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCan } from "@/lib/stores/brand-store";

export type Kind = "reel" | "story" | "campaign" | null;
export type Channel = "sms" | "app";

export const kindLabel = (kind: Kind) => (kind === "reel" ? "Reel" : kind === "story" ? "Story" : kind === "campaign" ? "Campaign" : "Reel or story?");

/** "Text" or "App", with an icon: where a message was written or sent. */
export function ChannelMarker({ channel, className }: { channel: Channel; className?: string }) {
  const Icon = channel === "sms" ? Smartphone : Monitor;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", className)}>
      <Icon className="h-3 w-3" aria-hidden="true" />
      {channel === "sms" ? "Text" : "App"}
    </span>
  );
}

/** New reel / New story / New campaign: opens a new chat for this brand (a campaign plans and makes many videos). */
export function NewThreadButtons({
  brandId,
  size = "sm",
  variant = "buttons",
  onStarted,
}: {
  brandId: string | undefined;
  size?: "sm" | "default";
  /** "nav": a ChatGPT-style vertical list for the sidebar. */
  variant?: "buttons" | "nav";
  /** Called with the new thread instead of opening its page (the dashboard opens it in a panel). */
  onStarted?: (conversationId: string) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<"reel" | "story" | "campaign" | null>(null);
  const canEdit = useCan("edit", brandId);

  const start = async (kind: "reel" | "story" | "campaign") => {
    if (!brandId) return;
    setBusy(kind);
    try {
      const res = await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandId, kind }),
      });
      const json = (await res.json().catch(() => ({}))) as { conversationId?: string; error?: string };
      if (!res.ok || !json.conversationId) throw new Error(json.error ?? `HTTP ${res.status}`);
      if (onStarted) {
        onStarted(json.conversationId);
        setBusy(null);
      } else router.push(`/chats/${json.conversationId}`);
      // The chats column stays on screen now, so the button must come back from "Starting...".
      setBusy(null);
    } catch (e) {
      toast.error(`Could not start: ${(e as Error).message}`);
      setBusy(null);
    }
  };

  // A Viewer cannot start a chat (the server refuses it).
  if (!canEdit) return null;

  if (variant === "nav") {
    const items = [
      { kind: "reel" as const, label: "New reel", Icon: Clapperboard },
      { kind: "story" as const, label: "New story", Icon: Film },
      { kind: "campaign" as const, label: "New campaign", Icon: Megaphone },
    ];
    return (
      <div className="flex flex-col gap-0.5">
        {items.map(({ kind, label, Icon }) => (
          <button
            key={kind}
            type="button"
            onClick={() => start(kind)}
            disabled={!brandId || busy !== null}
            className="flex h-9 w-full items-center gap-3 rounded-lg px-2.5 text-sm text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
          >
            <Icon className="h-[18px] w-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
            {busy === kind ? "Starting..." : label}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Button size={size} onClick={() => start("reel")} disabled={!brandId || busy !== null}>
        <Clapperboard className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        {busy === "reel" ? "Starting..." : "New reel"}
      </Button>
      <Button size={size} variant="outline" onClick={() => start("story")} disabled={!brandId || busy !== null}>
        <Film className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        {busy === "story" ? "Starting..." : "New story"}
      </Button>
      <Button size={size} variant="outline" onClick={() => start("campaign")} disabled={!brandId || busy !== null}>
        <Megaphone className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        {busy === "campaign" ? "Starting..." : "New campaign"}
      </Button>
    </div>
  );
}
