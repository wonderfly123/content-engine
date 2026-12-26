"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { formatDistanceStrict } from "date-fns";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MAX_REPLY, type CommentReplyAction, type CommentReplyActivity, type ReplyStatus } from "@/lib/comment-replies/types";
import { cn } from "@/lib/utils";
import { replyRequest } from "./api";
import { withRow, type CommentPages } from "./cache";
import { STATUS_LABELS } from "./status";
import type { CommentFocus } from "./use-focus-comment";

const BADGES: Record<ReplyStatus, "default" | "secondary" | "destructive" | "outline"> = {
  pending: "outline",
  drafted: "default",
  held: "default",
  queued: "secondary",
  sent: "secondary",
  skipped: "outline",
  failed: "destructive",
};

interface Props {
  brandId: string;
  item: CommentReplyActivity;
  canEdit: boolean;
  now: number;
  /** Set when the reply can be picked for bulk send. */
  select?: { checked: boolean; onChange: (checked: boolean) => void };
  /** A bulk send is running. */
  locked: boolean;
  /** Set for a few seconds when a link led here: scrolled to and lightly highlighted. */
  focus?: CommentFocus;
}

/** One comment, its reply, and what a brand admin can do with it. */
export function ActivityRow({ brandId, item, canEdit, now, select, locked, focus }: Props) {
  const row = useRef<HTMLLIElement>(null);
  // A new object for each link followed, so a refresh never scrolls again.
  useEffect(() => {
    if (!focus) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.current?.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
  }, [focus]);
  const qc = useQueryClient();
  const key = ["comment-replies", brandId];
  // The text being written; null while the editor is closed.
  const [text, setText] = useState<string | null>(null);

  const act = useMutation({
    mutationFn: (action: CommentReplyAction) => replyRequest(brandId, item.id, action),
    onSuccess: async (next) => {
      await qc.cancelQueries({ queryKey: key });
      qc.setQueryData<CommentPages>(key, (old) => old && withRow(old, next));
      setText(null);
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ["alerts"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const busy = act.isPending || (locked && Boolean(select));
  const sending = act.isPending && act.variables?.action === "send";

  const actionable = canEdit && (item.status === "drafted" || item.status === "held" || item.status === "failed");
  const sendAsIs = item.status !== "held" && Boolean(item.reply);
  const editing = actionable && text !== null;
  const explained = item.status === "held" || item.status === "skipped" || item.status === "failed";

  const dismiss = (
    <Button size="sm" variant="ghost" disabled={busy} onClick={() => act.mutate({ action: "dismiss" })}>
      {act.isPending && !sending ? "Dismissing…" : "Dismiss"}
    </Button>
  );

  return (
    <li
      ref={row}
      className={cn(
        "-mx-2 flex flex-col gap-2 px-2 py-3 transition-colors duration-1000 motion-reduce:transition-none",
        item.status === "skipped" && "opacity-60",
        focus && "rounded-md bg-accent",
      )}
      aria-busy={busy}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {select && (
          <input
            type="checkbox"
            className="h-3.5 w-3.5 accent-primary"
            aria-label={`Select the reply to @${item.username}`}
            checked={select.checked}
            disabled={busy}
            onChange={(e) => select.onChange(e.target.checked)}
          />
        )}
        <span className="text-sm font-medium">@{item.username}</span>
        <span className="text-xs text-muted-foreground">{formatDistanceStrict(new Date(item.at), Math.max(now, Date.parse(item.at)), { addSuffix: true })}</span>
        {item.postUrl && (
          <a href={item.postUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline-offset-4 hover:underline">
            View post
          </a>
        )}
        <Badge variant={BADGES[item.status]} className="ml-auto">{STATUS_LABELS[item.status]}</Badge>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm">{item.comment}</p>
      {item.reply && !editing && (
        <p className="ml-3 whitespace-pre-wrap break-words border-l-2 pl-3 text-sm text-muted-foreground">{item.reply}</p>
      )}
      {explained && item.reason && <p className="text-xs text-muted-foreground">{item.reason}</p>}

      {editing ? (
        <div className="flex flex-col gap-2">
          <Textarea
            aria-label={`Reply to @${item.username}`}
            autoFocus
            rows={3}
            value={text}
            maxLength={MAX_REPLY}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={busy || !text.trim()} onClick={() => act.mutate({ action: "send", text: text.trim() })}>
              {sending ? "Sending…" : "Send"}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setText(null)}>
              Cancel
            </Button>
            <span className="ml-auto text-xs tabular-nums text-muted-foreground">{text.length} / {MAX_REPLY}</span>
          </div>
        </div>
      ) : (
        actionable && (
          <div className="flex flex-wrap gap-2">
            {sendAsIs && (
              <Button size="sm" disabled={busy} onClick={() => act.mutate({ action: "send" })}>
                {sending ? "Sending…" : "Send"}
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setText((item.reply ?? "").slice(0, MAX_REPLY))}>
              {sendAsIs ? "Edit" : "Write a reply"}
            </Button>
            {dismiss}
          </div>
        )
      )}
    </li>
  );
}
