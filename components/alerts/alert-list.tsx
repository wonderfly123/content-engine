"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CommentPreviews } from "@/components/alerts/comment-previews";
import { alertIcon, alertIconClass } from "@/components/alerts/alert-icon";
import { EmptyState } from "@/components/empty-state";
import { cn } from "@/lib/utils";
import { useOpenComments } from "@/components/alerts/use-open-comments";
import type { WaitingCommentPreview } from "@/lib/comment-replies/types";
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
  waiting?: number;
  comments?: WaitingCommentPreview[];
}

interface AlertListProps {
  alerts: SystemAlertDTO[];
  loading?: boolean;
  /** Called when a link leads somewhere the panel would cover. */
  onNavigate?: () => void;
}

export function AlertList({ alerts, loading, onNavigate }: AlertListProps) {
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
        icon={Bell}
        title="No alerts"
        description="Nothing needs your attention right now."
      />
    );
  }
  return (
    <ul className="divide-y" role="list">
      {alerts.map((a) => {
        const Icon = alertIcon(a.kind);
        return (
          <li key={a.id} className="flex items-start gap-3 py-3">
            <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", alertIconClass(a.kind))} aria-hidden="true" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <p className="text-sm font-medium truncate">{a.title}</p>
                {a.channel && (
                  <Badge variant="secondary" className="capitalize">
                    {a.channel}
                  </Badge>
                )}
              </div>
              {a.comments?.length ? (
                <CommentPreviews brandId={a.brandId} comments={a.comments} waiting={a.waiting ?? a.comments.length} onNavigate={onNavigate} />
              ) : (
                <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">
                  {a.detail}
                </p>
              )}
              <p className="mt-1 text-[10px] uppercase tracking-wide text-muted-foreground/70">
                {new Date(a.at).toLocaleString()}
              </p>
              <div className="mt-2">
                <AlertAction alert={a} onNavigate={onNavigate} />
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function AlertAction({ alert, onNavigate }: { alert: SystemAlertDTO; onNavigate?: () => void }) {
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
          <Link
            href="/comments"
            onClick={() => {
              openComments(alert.brandId);
              onNavigate?.();
            }}
          >
            Go to comments
          </Link>
        </Button>
      );
    case "job_failed":
      return (
        <span className="text-xs text-muted-foreground">
          Will retry automatically.
        </span>
      );
    default:
      // A kind this copy of the app does not know yet: say nothing about it.
      return null;
  }
}
