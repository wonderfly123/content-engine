"use client";

import { AlertTriangle, MessageCircle, PlugZap, RotateCw, XCircle } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/empty-state";
import { useOpenComments } from "@/components/alerts/use-open-comments";
import { useChatsEnabledFor } from "@/lib/stores/brand-store";

export interface SystemAlertDTO {
  id: string;
  kind: "job_failed" | "channel_disconnected" | "post_failed" | "edit_failed" | "clip_not_shrunk" | "comments_waiting";
  brandId: string | null;
  title: string;
  detail: string;
  entityId: string;
  channel?: string;
  at: string;
}

interface AlertListProps {
  alerts: SystemAlertDTO[];
  loading?: boolean;
}

function iconFor(kind: SystemAlertDTO["kind"]) {
  switch (kind) {
    case "job_failed":
      return RotateCw;
    case "channel_disconnected":
      return PlugZap;
    case "post_failed":
      return XCircle;
    case "comments_waiting":
      return MessageCircle;
    default:
      return AlertTriangle;
  }
}

export function AlertList({ alerts, loading }: AlertListProps) {
  if (loading) {
    return (
      <p className="text-sm text-muted-foreground" aria-busy="true">
        Loading alerts…
      </p>
    );
  }
  if (alerts.length === 0) {
    return (
      <EmptyState
        icon={AlertTriangle}
        title="No alerts"
        description="The system has nothing to flag right now."
      />
    );
  }
  return (
    <ul className="divide-y" role="list">
      {alerts.map((a) => {
        const Icon = iconFor(a.kind);
        return (
          <li key={a.id} className="flex items-start gap-3 py-3">
            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <p className="text-sm font-medium truncate">{a.title}</p>
                {a.channel && (
                  <Badge variant="secondary" className="capitalize">
                    {a.channel}
                  </Badge>
                )}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">
                {a.detail}
              </p>
              <p className="mt-1 text-[10px] uppercase tracking-wide text-muted-foreground/70">
                {new Date(a.at).toLocaleString()}
              </p>
              <div className="mt-2">
                <AlertAction alert={a} />
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function AlertAction({ alert }: { alert: SystemAlertDTO }) {
  const chatsOn = useChatsEnabledFor(alert.brandId);
  const openComments = useOpenComments();
  switch (alert.kind) {
    case "edit_failed":
    case "clip_not_shrunk":
      // With Chats off for the brand there is no chat to open.
      if (!chatsOn) return null;
      return (
        <Button asChild size="sm" variant="outline">
          <Link href={`/chats/${alert.entityId}`} aria-label="Open the chat">
            Open chat
          </Link>
        </Button>
      );
    case "channel_disconnected":
      return (
        <Button asChild size="sm" variant="outline">
          <Link href="/settings?tab=social-accounts" aria-label="Reconnect channel">
            Reconnect
          </Link>
        </Button>
      );
    case "post_failed":
      return (
        <Button asChild size="sm" variant="outline">
          <Link href="/calendar" aria-label="Review failed post">
            Review
          </Link>
        </Button>
      );
    case "comments_waiting":
      return (
        <Button asChild size="sm" variant="outline">
          <Link href="/comments" onClick={() => openComments(alert.brandId)}>
            Open comments
          </Link>
        </Button>
      );
    case "job_failed":
    default:
      return (
        <span className="text-xs text-muted-foreground">
          Will retry automatically.
        </span>
      );
  }
}
